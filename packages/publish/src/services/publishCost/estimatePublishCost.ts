import type { IItem } from '@seedprotocol/sdk'
import type { TransactionTag } from '@seedprotocol/sdk'
import { getConfigRef, getPublishConfig } from '~/config'
import { getPublishWallet } from '~/helpers/publishWalletRegistry'
import { signedDataItemByteLength } from '~/helpers/arweave'
import { getTurboFreeUploadLimitBytes } from '~/helpers/turbo'
import { getPublishViemChain } from '~/helpers/chainConfig'
import { resolvePublishPayment } from '~/payment'
import { expectedPartCount } from '~/helpers/publishParts'
import { PLACEHOLDER_ARWEAVE_TX_ID } from '~/helpers/publishSize'
import { normalizePublishRequest } from '../publish/actors/publishRequestNormalize'
import { PUBLISH_GAS_HEURISTICS, heuristicPublishGas } from './gasHeuristics'
import { getCachedMarketRates, type MarketRates } from './marketRates'
import type { EstimatePublishCostOptions, PublishCostEstimate, PublishMode, PublishWorkSummary } from './types'
import { estimateUpload, type UploadLimits } from './uploadEstimate'

const WINSTON_PER_AR = 1e12
const WEI_PER_ETH = 1e18
/** Arweave charges every transaction for at least this much data; a bundle is one transaction. */
export const ARWEAVE_MIN_CHARGED_BYTES = 256 * 1024
/**
 * Turbo's free data item size when its `/v1/info` doesn't answer (102,400 bytes; Turbo reported
 * 107,520 on 2026-10-17).
 */
export const TURBO_FREE_BYTES = 100 * 1024
const TURBO_FREE_BYTES_CACHE_MS = 10 * 60_000
/** Gas for an EIP-7702 authorization to an account with no code (EIP-7702's PER_EMPTY_ACCOUNT_COST). */
export const PER_EMPTY_ACCOUNT_COST = 25_000n

type PublishCostFlags = {
  evmUserPays?: boolean
  /** `payment.gas.fallback`: the user pays if the sponsor declines. */
  evmFallback?: 'user'
  arweaveUserPays?: boolean
  /** Ignored: uploads are always bundled. Accepted so a previous estimate's `arweave.path` can be passed back. */
  arweavePath?: 'bundler'
  /** Where uploads go; with 'turbo' small uploads are free. */
  uploadTo?: 'upload-api' | 'turbo'
  /** Largest data item Turbo stores for free (default {@link TURBO_FREE_BYTES}). */
  freeBytes?: number
  /** Tags every upload carries beyond Content-SHA-256 and Content-Type (`arweaveUploadTags`). */
  uploadTags?: TransactionTag[]
  /** Uploads per bundle, in order; each bundle pays the minimum. Default one bundle. */
  uploadBatches?: number[]
  /** The publish chain is a testnet. */
  testnet?: boolean
  /** The configured blob store's `id` (default `arweave`). */
  storeId?: string
  /** Whether the blob store sends uploads through the upload API or Turbo (default true). */
  usesUploadApi?: boolean
  /** PublishConfig's upload limits, for `upload`. */
  uploadLimits?: UploadLimits
  /** Gas beyond the attestations: the EIP-7702 authorization of an EOA's first publish through the Seed delegate. */
  authorizationGas?: bigint
  /** Transactions beyond the first of a split publish (ADR 0036); each adds the heuristic's base gas. */
  extraTransactions?: number
}

/** Who pays, from the same resolution the publish flow uses ({@link resolvePublishPayment}). */
function readPublishFlags(): PublishCostFlags & {
  turbo?: { uploadUrl: string; paymentUrl: string }
} {
  let testnet = false
  try {
    testnet = getPublishViemChain().testnet === true
  } catch {
    testnet = false
  }
  try {
    const config = getPublishConfig()
    const payment = resolvePublishPayment(config, getPublishWallet())
    return {
      evmUserPays: payment.gas.payer === 'user',
      ...(payment.gas.fallback && { evmFallback: payment.gas.fallback }),
      arweaveUserPays: payment.storage.payer === 'user',
      uploadTo: payment.storage.uploadTo,
      turbo: payment.storage.turbo,
      uploadTags: config.arweaveUploadTags,
      storeId: config.blobStore?.id ?? 'arweave',
      usesUploadApi: config.blobStore?.usesUploadApi ?? true,
      testnet,
      uploadLimits: {
        maxUploadBytes: config.maxUploadBytes,
        confirmUploadAboveBytes: config.confirmUploadAboveBytes,
        uplinkBitsPerSecond: config.uplinkBitsPerSecond,
      },
    }
  } catch {
    return { evmUserPays: true, arweaveUserPays: false, uploadTo: 'upload-api', testnet }
  }
}

const turboFreeBytesCache = new Map<string, { bytes: number; at: number }>()

/** Turbo's free data item size, read from its `/v1/info` at most every 10 minutes per endpoint. */
async function turboFreeBytes(turbo: { uploadUrl: string; paymentUrl: string }): Promise<number> {
  const cached = turboFreeBytesCache.get(turbo.uploadUrl)
  if (cached && Date.now() - cached.at < TURBO_FREE_BYTES_CACHE_MS) return cached.bytes
  const live = await getTurboFreeUploadLimitBytes(turbo)
  // 0: Turbo didn't answer or didn't say. Don't cache the fallback, so the next estimate asks again.
  if (live <= 0) return TURBO_FREE_BYTES
  turboFreeBytesCache.set(turbo.uploadUrl, { bytes: live, at: Date.now() })
  return live
}

/** Clears the cached Turbo free size (tests). */
export function resetTurboFreeBytesCache(): void {
  turboFreeBytesCache.clear()
}

/**
 * Tags an upload's data item carries, for its size: Content-SHA-256 (64 hex characters), a
 * Content-Type as long as `application/octet-stream` (a composite upload's), then the configured ones.
 */
function sizingTags(uploadTags: TransactionTag[] | undefined): TransactionTag[] {
  return [
    { name: 'Content-SHA-256', value: '0'.repeat(64) },
    { name: 'Content-Type', value: 'application/octet-stream' },
    ...(uploadTags ?? []),
  ]
}

/** The bytes Arweave (or Turbo) charges for, given where the uploads go, on the signed data items. */
export function chargedUploadBytes(
  work: Pick<PublishWorkSummary, 'uploadCount' | 'uploadBytes' | 'uploadSizes'>,
  uploadTo: 'upload-api' | 'turbo' = 'upload-api',
  options?: { freeBytes?: number; uploadTags?: TransactionTag[]; uploadBatches?: number[] },
): number {
  const sizes =
    work.uploadSizes ??
    (work.uploadCount > 0 ? Array.from({ length: work.uploadCount }, () => work.uploadBytes / work.uploadCount) : [])
  if (sizes.length === 0) return 0
  const tags = sizingTags(options?.uploadTags)
  const signed = sizes.map((size) => signedDataItemByteLength(size, tags))
  if (uploadTo === 'turbo') {
    const freeBytes = options?.freeBytes ?? TURBO_FREE_BYTES
    return signed.filter((size) => size > freeBytes).reduce((a, b) => a + b, 0)
  }
  // Each bundle is one Arweave transaction, charged for at least the minimum.
  const batches = options?.uploadBatches ?? [signed.length]
  let charged = 0
  let start = 0
  for (const count of batches) {
    const bundle = signed.slice(start, start + count)
    start += count
    if (bundle.length > 0) charged += Math.max(bundle.reduce((a, b) => a + b, 0), ARWEAVE_MIN_CHARGED_BYTES)
  }
  return charged
}

function roundUsd(n: number): number {
  return Math.round(n * 100) / 100
}

export function combinePublishCostEstimate(
  work: PublishWorkSummary,
  rates: MarketRates,
  flags?: PublishCostFlags,
): PublishCostEstimate {
  const uploadTo = flags?.uploadTo ?? 'upload-api'
  const freeBytes = uploadTo === 'turbo' ? (flags?.freeBytes ?? TURBO_FREE_BYTES) : 0
  return priceEstimate(
    work,
    heuristicPublishGas(work) +
      (flags?.authorizationGas ?? 0n) +
      PUBLISH_GAS_HEURISTICS.BASE * BigInt(flags?.extraTransactions ?? 0),
    chargedUploadBytes(work, uploadTo, { freeBytes, uploadTags: flags?.uploadTags, uploadBatches: flags?.uploadBatches }),
    rates,
    {
      evmUserPays: flags?.evmUserPays ?? true,
      evmFallback: flags?.evmFallback,
      arweaveUserPays: flags?.arweaveUserPays ?? false,
      testnet: flags?.testnet ?? false,
      uploadTo,
      freeBytes,
      storeId: flags?.storeId ?? 'arweave',
      usesUploadApi: flags?.usesUploadApi ?? true,
    },
    estimateUpload(work, flags?.uploadLimits),
  )
}

/**
 * `estimate` at new market rates: the same gas, charged bytes and payers, without re-summarizing
 * the item or reading the config again.
 */
export function repricePublishCostEstimate(
  estimate: PublishCostEstimate,
  rates: MarketRates,
): PublishCostEstimate {
  const { arweave } = estimate
  const repriced = priceEstimate(estimate.work, estimate.evm.gas, arweave?.chargedBytes ?? 0, rates, {
    evmUserPays: estimate.evm.userPays,
    evmFallback: estimate.evm.fallback,
    arweaveUserPays: arweave?.userPays ?? false,
    testnet: estimate.evm.testnet,
    uploadTo: arweave?.uploadTo ?? 'upload-api',
    freeBytes: arweave?.freeBytes ?? 0,
    storeId: estimate.storage.store,
    usesUploadApi: estimate.storage.priced,
  }, estimate.upload)
  return estimate.expectedPublishTransactions === undefined
    ? repriced
    : { ...repriced, expectedPublishTransactions: estimate.expectedPublishTransactions }
}

function priceEstimate(
  work: PublishWorkSummary,
  gas: bigint,
  chargedBytes: number,
  rates: MarketRates,
  flags: {
    evmUserPays: boolean
    evmFallback?: 'user'
    arweaveUserPays: boolean
    testnet: boolean
    uploadTo: 'upload-api' | 'turbo'
    freeBytes: number
    storeId: string
    usesUploadApi: boolean
  },
  upload: PublishCostEstimate['upload'],
): PublishCostEstimate {
  const { evmUserPays, arweaveUserPays, testnet } = flags
  const evmWei = gas * rates.gasPriceWei
  const evmEth = Number(evmWei) / WEI_PER_ETH
  // Testnet ETH is worth nothing; mainnet's ETH-USD price doesn't apply to it.
  const evmUsd = testnet ? 0 : evmEth * rates.ethUsd

  const winston = Math.max(0, Math.round(chargedBytes * rates.winstonPerByte))
  const ar = winston / WINSTON_PER_AR
  const arUsd = flags.usesUploadApi ? ar * rates.arUsd : 0

  return {
    totalUsd: roundUsd(evmUsd + arUsd),
    evm: {
      eth: evmEth.toPrecision(6),
      usd: roundUsd(evmUsd),
      gas,
      userPays: evmUserPays,
      ...(flags.evmFallback && { fallback: flags.evmFallback }),
      testnet,
    },
    ...(flags.usesUploadApi && {
      arweave: {
        ar: ar.toPrecision(6),
        usd: roundUsd(arUsd),
        bytes: work.uploadBytes,
        chargedBytes,
        uploadCount: work.uploadCount,
        uploadTo: flags.uploadTo,
        freeBytes: flags.freeBytes,
        path: 'bundler' as const,
        userPays: arweaveUserPays,
      },
    }),
    storage: { store: flags.storeId, priced: flags.usesUploadApi },
    prices: {
      ethUsd: rates.ethUsd,
      arUsd: rates.arUsd,
      fetchedAt: rates.fetchedAt,
    },
    upload,
    work,
    estimatedAt: Date.now(),
  }
}

/**
 * How the estimate counts a reference back to an item the publish creates, by the route the publish
 * takes: linked (counted) through the publish contract, deferred (not counted) when it attests
 * directly to EAS, as with `useDirectEas` or a registered wallet whose publisher is an EOA. Linked
 * when there is no config or wallet, or the publisher's account can't be read.
 */
async function defaultBackReferences(): Promise<'link' | 'defer'> {
  const config = getConfigRef()
  if (!config) return 'link'
  if (config.useDirectEas) return 'defer'
  if (config.useModularExecutor) return 'link'
  const wallet = getPublishWallet()
  const publisher = wallet?.publisherAddress ?? wallet?.txSender.address
  if (!publisher) return 'link'
  try {
    const { resolveAttestationStrategy } = await import('../publish/actors/checking')
    return (await resolveAttestationStrategy(publisher, wallet?.txSender)) === 'multiPublish' ? 'link' : 'defer'
  } catch {
    return 'link'
  }
}

/**
 * {@link PER_EMPTY_ACCOUNT_COST} when the registered wallet's EOA delegates to the Seed delegate with
 * this publish (ADR 0040), else 0.
 */
export async function authorizationGas(): Promise<bigint> {
  const config = getConfigRef()
  if (!config || config.useDirectEas || config.useModularExecutor) return 0n
  const wallet = getPublishWallet()
  const publisher = wallet?.publisherAddress ?? wallet?.txSender.address
  if (!publisher) return 0n
  try {
    const { sendsThroughSeedDelegate } = await import('~/helpers/seedDelegate')
    return (await sendsThroughSeedDelegate(publisher, wallet?.txSender)) === 'will_delegate' ? PER_EMPTY_ACCOUNT_COST : 0n
  } catch {
    return 0n
  }
}

/**
 * How many transactions a publish through the contract goes out in (ADR 0036), counted as `checking`
 * does: the payload built with a placeholder id for each upload, then {@link expectedPartCount}.
 * Undefined when the payload can't be built or a unit is too large for a transaction, which the
 * publish refuses; the estimate is for pricing, so those don't fail it.
 */
async function expectedPublishTransactionsOf(
  item: IItem<any>,
  publishMode: PublishMode | undefined,
): Promise<number | undefined> {
  try {
    const { summarizePublishUploads, validateItemForPublish } = await import('@seedprotocol/sdk')
    const uploads = await summarizePublishUploads(item, { publishMode })
    const placeholderUploads = uploads.uploadTargets.map((target) => ({ ...target, txId: PLACEHOLDER_ARWEAVE_TX_ID }))
    const validation = await validateItemForPublish(item, placeholderUploads, {
      publishMode: publishMode ?? 'patch',
      backReferences: 'link',
    })
    if (!validation.isValid) return undefined
    return expectedPartCount(validation.payload.map((request) => normalizePublishRequest(request)))
  } catch {
    return undefined
  }
}

export async function estimatePublishCost(
  item: IItem<any>,
  options?: EstimatePublishCostOptions,
): Promise<PublishCostEstimate> {
  const { turbo, ...flags } = readPublishFlags()
  if (flags.uploadTo === 'turbo' && turbo) flags.freeBytes = await turboFreeBytes(turbo)
  let work = options?.work
  let expectedPublishTransactions: number | undefined
  if (!work) {
    const { summarizePublishWork } = await import('@seedprotocol/sdk')
    const backReferences = options?.backReferences ?? (await defaultBackReferences())
    work = await summarizePublishWork(item, { publishMode: options?.publishMode, backReferences })
    // Linked back references are the contract's route, the one that splits into parts.
    if (backReferences === 'link') {
      expectedPublishTransactions = await expectedPublishTransactionsOf(item, options?.publishMode)
    }
  }
  if (options?.arweaveStorage) {
    flags.usesUploadApi = true
    flags.storeId = 'arweave'
  }
  if (options?.uploadTags) flags.uploadTags = options.uploadTags
  if (options?.uploadBatches) flags.uploadBatches = options.uploadBatches
  flags.authorizationGas = await authorizationGas()
  // Each part after the first is a transaction of its own, with its own base cost.
  flags.extraTransactions = Math.max(0, (expectedPublishTransactions ?? 1) - 1)
  const rates = options?.rates ?? (await getCachedMarketRates())
  const estimate = combinePublishCostEstimate(work, rates, flags)
  return expectedPublishTransactions === undefined ? estimate : { ...estimate, expectedPublishTransactions }
}
