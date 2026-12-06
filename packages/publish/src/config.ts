import { assertPublishPaymentConfig, resolveSponsorGas } from './payment'
import {
  DEFAULT_ARWEAVE_GRAPHQL_URL,
  setAdditionalSyncAddresses,
  setGetPublisherForNewSeeds,
  setPublishExecutor,
  setRevokeExecutor,
  whenLeaderTab,
  type TransactionTag,
} from '@seedprotocol/sdk'
import type { Chain } from 'viem'
import type { InAppWalletAuth } from 'thirdweb/wallets'
import { revokeAttestations } from './services/revoke/revokeAttestations'
import { publishItem } from './helpers/publishItem'
import {
  configureEasReadChain,
  expectEasReadChain,
  resolveEasChainDeployment,
  type EasChainDeployment,
} from '@seedprotocol/eas'
import { MANAGED_ACCOUNT_FACTORY_ADDRESSES, SEED_DELEGATE_ADDRESSES } from './helpers/constants'
import { ethers } from 'ethers'
import { DEFAULT_PUBLISH_CHAIN } from './helpers/defaultChain'
import { getPublishWallet } from './helpers/publishWalletRegistry'

// initPublish will set the chain. Until then the SDK's EAS sync waits instead of reading the
// default chain into a local DB that publish is about to point elsewhere.
expectEasReadChain('publish')

/** Result from DataItem signing (compatible shape for createAttestations) */
export interface ArweaveDataItemInfoResult {
  transaction: { id: string }
  versionId?: string
  modelName?: string
}

export type PublishAccountMode = 'eoa' | 'eip7702'

export interface ThirdwebWalletOptions {
  /**
   * Bundler for the managed (EIP-4337, EntryPoint v0.6) smart account's UserOps. Defaults to
   * Thirdweb's hosted bundler for the chain; required on a local chain. This is the bundler a
   * local twin uses, not the top-level {@link PublishConfig.bundlerUrl}.
   */
  bundlerUrl?: string
  /**
   * Sponsor gas through Thirdweb: the managed smart account's UserOps and, in `'EIP7702'` mode,
   * the in-app EOA's transactions. Default `true` (`false` with `payment: { gas: 'user' }`). Set `false` where Thirdweb's paymaster is
   * unavailable (local chains); the accounts then pay their own gas and must hold ETH.
   */
  sponsorGas?: boolean
  /**
   * How the user's in-app EOA (the managed account's admin) sends its own transactions, such as
   * installing the Seed executor: `'EIP7702'` (default) goes through Thirdweb's hosted EIP-7702
   * service (gas-sponsored per `sponsorGas`); `'EOA'` sends plain transactions and needs ETH.
   * A local chain requires `'EOA'`: the wallet throws for `'EIP7702'` there. The address is the
   * same either way.
   */
  modularWalletMode?: 'EIP7702' | 'EOA'
  /**
   * Sign-in options for both in-app wallets, in the order the connect modal shows them. Default
   * `['farcaster', 'email', 'passkey', 'phone']`.
   *
   * An in-app wallet belongs to the login that created it. Removing an option stops new sign-ins
   * with it and locks out returning users who never linked another login to their account.
   */
  authOptions?: InAppWalletAuth[]
}

/** The in-app wallets' sign-in options when {@link ThirdwebWalletOptions.authOptions} is unset. */
const DEFAULT_IN_APP_AUTH_OPTIONS: readonly InAppWalletAuth[] = ['farcaster', 'email', 'passkey', 'phone']

export interface PublishConfig {
  /**
   * Thirdweb client id — only required when using `@seedprotocol/publish/thirdweb`.
   * When set without `rpcUrl`, the public client falls back to Thirdweb’s RPC edge.
   * Browser client ids are usually locked to app origins; Node servers should also set
   * `thirdwebSecretKey` or those RPC and bundler calls return 401.
   */
  thirdwebClientId?: string
  /**
   * Thirdweb secret key for server-side clients. Sent as `x-secret-key` on viem reads
   * of the Thirdweb RPC URL, and passed to `createThirdwebClient` for sends.
   * Do not ship this to the browser. It does not replace `rpcUrl` or `thirdwebClientId`
   * when building the viem RPC URL.
   */
  thirdwebSecretKey?: string
  /**
   * Viem chain for reads, writes and wallet connection. Defaults to Optimism Sepolia.
   * Any EVM chain with EAS deployed works. Chains in `EAS_CHAIN_DEPLOYMENTS` (`@seedprotocol/eas`)
   * resolve contract addresses automatically; others need {@link easContractAddress} and
   * {@link schemaRegistryAddress}.
   */
  chain?: Chain
  /** EAS contract on {@link chain}. Defaults to the known deployment for `chain.id`. */
  easContractAddress?: string
  /** EAS SchemaRegistry on {@link chain}. Defaults to the known deployment for `chain.id`. */
  schemaRegistryAddress?: string
  /**
   * Thirdweb ManagedAccount factory on {@link chain}. Only used by managed / modular account flows.
   * Built in for Optimism Sepolia; required on other chains when those flows are enabled.
   */
  managedAccountFactoryAddress?: string
  /**
   * Seed EIP-7702 delegate on {@link chain} (ADR 0040). With `accountMode: 'eip7702'`, EOAs delegate
   * to it and publish with `multiPublish` as themselves. Defaults to the known deployment for
   * `chain.id`; without one, EOAs delegate to `Simple7702Account` and attest through EAS directly.
   * Pass `false` to publish without the Seed delegate even on a chain that has one. An empty or
   * blank string throws from `initPublish`.
   */
  seedDelegateAddress?: string | false
  /**
   * JSON-RPC URL for the publish chain. Required when `thirdwebClientId` is unset.
   * Prefer a public chain RPC from Node. A domain-locked client id in the default
   * Thirdweb URL returns 401 unless `thirdwebSecretKey` is also set.
   * Thirdweb wallets and contract calls use it too; without it they use Thirdweb's RPC edge.
   */
  rpcUrl?: string
  /**
   * Thirdweb in-app wallet settings (`@seedprotocol/publish/thirdweb`). Defaults suit Thirdweb-hosted
   * chains; a local chain (e.g. the OP Sepolia twin) needs `bundlerUrl`, `sponsorGas: false` and
   * `modularWalletMode: 'EOA'`.
   */
  thirdweb?: ThirdwebWalletOptions
  /**
   * Who pays for publishes: `gas` (`'sponsored'` | `'user'`) and `storage` (`'operator'` |
   * `'user'`). Optional; the settings below decide when it's left out. When set, it supplies
   * their defaults (e.g. `gas: 'user'` makes Thirdweb wallets unsponsored) and `initPublish`
   * throws on a contradiction. See `resolvePublishPayment`.
   */
  payment?: import('./payment').PublishPaymentConfig
  /**
   * EntryPoint v0.8 bundler for the permissionless EIP-7702 `SeedTxSender` used by non-Thirdweb
   * wallets. Setting it switches `accountMode` to `eip7702`. Not used by Thirdweb wallets: a local
   * twin's (v0.6) bundler goes in {@link ThirdwebWalletOptions.bundlerUrl}. A bundler that
   * reports no v0.8 support is rejected when the sender is created.
   */
  bundlerUrl?: string
  /**
   * Paymaster / sponsorship endpoint for permissionless EIP-7702 sends. Defaults to `bundlerUrl`,
   * so the bundler is asked to sponsor; set `payment: { gas: 'user' }` to send without a paymaster.
   */
  paymasterUrl?: string
  /**
   * How non-Thirdweb wallets submit txs. Defaults to `eip7702` when `bundlerUrl` is set, else `eoa`.
   */
  accountMode?: PublishAccountMode
  /**
   * Upload API base URL (e.g. from VITE_UPLOAD_API_BASE_URL or NEXT_PUBLIC_UPLOAD_API_BASE_URL). Data
   * items are uploaded to its bundler routes. Required unless `payment.storage` is `'user'`.
   */
  uploadApiBaseUrl?: string
  /**
   * @deprecated Not read by publish. It uses `uploadApiBaseUrl` and `arweaveGraphqlUrl`: resolve
   * them once at app bootstrap with
   * `resolveSeedGatewayEndpoints(seedGatewayConfigFromSeedConfig(config))` and pass those instead.
   */
  gatewayTransport?: 'http-gateway' | 'hyper' | 'hybrid'
  /** Operator Gateway Hyper key (z32) — informational; sidecar is configured separately. */
  gatewayHyperKey?: string
  /**
   * Optional origin for verifying uploads via `GET /api/upload/arweave/data/:id`.
   * Defaults to {@link uploadApiBaseUrl} (e.g. set `ARWEAVE_UPLOAD_API_BASE_URL` as `uploadApiBaseUrl`).
   */
  arweaveUploadVerificationBaseUrl?: string
  /**
   * Arweave gateway GraphQL URL for resolving L1 bundle tx ids after bundler upload.
   * Defaults to {@link DEFAULT_ARWEAVE_GRAPHQL_URL}.
   */
  arweaveGraphqlUrl?: string
  /**
   * Bypass the SeedProtocol contract and call EAS attest/multiAttest directly from the user's wallet.
   * Default: false (uses contract multiPublish).
   */
  useDirectEas?: boolean
  /**
   * Seed executor module (SeedProtocolExecutor). Must match the executor pinned by the
   * ManagedAccount's `SeedExecutorRouterExtension` (`readFactorySeedExecutor` reads it from the
   * factory). When set, onConnect / publish prep install it with `installSeedExecutor()` if
   * missing; accounts without the extension are skipped.
   */
  modularAccountModuleContract?: string
  /** @deprecated Not read: `installSeedExecutor()` takes no install data. */
  modularAccountModuleData?: string
  /**
   * Use the modular executor for multiPublish.
   * Default: false (uses the smart wallet executor).
   */
  useModularExecutor?: boolean
  /**
   * When true (and `useModularExecutor`), attempts to deploy / bootstrap the modular in-app wallet’s
   * EIP-7702 smart account on the publish chain via Thirdweb’s `deploySmartAccount` when bytecode is still empty.
   * When **undefined** and `useModularExecutor` is true, defaults to **true**. Set explicitly to **false** to surface
   * an error instead of auto-deploying.
   */
  autoDeployEip7702ModularAccount?: boolean
  /**
   * When true (and `useModularExecutor`), attempts to deploy the ManagedAccount via the factory
   * if it is not yet deployed on the publish chain. Default: false (surface `managed_not_ready` instead).
   */
  autoDeployManagedAccount?: boolean
  /**
   * Optional override for automatic ManagedAccount factory deploy when {@link autoDeployManagedAccount} is true.
   * When unset, uses Thirdweb `deploySmartAccount` on the managed EIP-4337 in-app wallet account.
   */
  deployManagedAccount?: (params: {
    managedAddress: string
    managedSigningAccount: import('./helpers/seedSigner').PublishWallet
  }) => Promise<void>
  /**
   * Called when optional wallet setup steps fail after connect (e.g. executor module install).
   */
  onWalletSetupWarning?: (error: unknown) => void
  /**
   * @deprecated Publish always uploads signed data items, to the upload API's bundler routes
   * (`uploadApiBaseUrl`) or, with `payment.storage: 'user'`, to Turbo. `true` is accepted and
   * ignored; `false` throws {@link PublishPaymentConfigError} from `initPublish`, since the L1
   * upload path it selected has been removed.
   */
  useArweaveBundler?: boolean
  /**
   * Where Image, File, Html and Json bytes go. Default: Arweave, through the upload API's bundler or
   * Turbo (`payment.storage`). The ids it returns are what storage seeds attest.
   */
  blobStore?: import('./blobStore/types').BlobStore
  /**
   * Tags appended to every Arweave upload after Content-SHA-256 / Content-Type (e.g. App-Name).
   * Merged at publish time with {@link CreatePublishOptions.arweaveUploadTags} as
   * `[...config, ...options]`.
   */
  arweaveUploadTags?: TransactionTag[]
  /**
   * Encrypts the uploads of private properties (ADR 0033): build it with
   * `createPrivateUploadEncryptor` from `@seedprotocol/encryption`, wrapping to the publisher's
   * registered key. Without it, publishing a private Html, Json, File, Image or ItemStorage value
   * fails with `PrivateUploadNotEncryptedError` (from `@seedprotocol/sdk`) before anything is
   * uploaded. Public uploads never reach it.
   */
  encryptPrivateUpload?: import('@seedprotocol/sdk').GetPublishUploadsOptions['encryptUpload']
  /**
   * Default Html embedded data-URI policy for publishes when not overridden per {@link CreatePublishOptions}.
   * Default behavior when unset: `materialize`.
   */
  htmlEmbeddedDataUriPolicy?: import('./types').HtmlEmbeddedDataUriPolicy
  /**
   * How publish writes Arweave links into Html (ADR 0025). `gateway` (default): `https://<public
   * gateway>/raw/<id>`, which loads anywhere and which Seed readers move onto their own gateways.
   * `ar`: `ar://<id>`, host-free, but only a Seed reader can load it.
   */
  htmlArweaveRefs?: import('@seedprotocol/sdk').HtmlArweaveRefs
  /**
   * Optional fallback: Signer for DataItem creation. Prefer passing at createPublish time.
   */
  dataItemSigner?: ethers.Wallet | import('./helpers/seedSigner').SeedSigner
  /**
   * Optional fallback: Sign DataItems. Prefer passing at createPublish time.
   * Each upload includes `tags` (content + configured {@link arweaveUploadTags}); forward them into the DataItem.
   */
  signDataItems?: (
    uploads: import('./services/publish/helpers/getPublishUploadData').PublishUploadData[]
  ) => Promise<ArweaveDataItemInfoResult[]>
  /**
   * Optional USD spot prices for publish cost estimates. When unset, Coinbase ETH-USD / AR-USD spots are used.
   * Results are cached for 60s.
   */
  getTokenPrices?: () => Promise<{ ethUsd: number; arUsd: number }>
  /**
   * Called when an author publish run reaches success with the resolved batch UID list.
   * Tool backends use this to call {@link import('./services/publishedBy').attestPublishedBy}.
   * Per-publish {@link CreatePublishOptions.onPublished} overrides this when set.
   */
  onPublished?: import('./services/publishedBy').OnPublishedCallback
  /**
   * Approves each publish before it spends anything; return `false` to refuse, or `{ token }` to
   * send a token to the upload API with the publish's requests. See {@link AuthorizePublish}.
   */
  authorizePublish?: import('./authorization').AuthorizePublish
  /**
   * Most ETH, in wei, an account may hold when `enrollPublishAutomation` adds a session key,
   * counting its balance and its EntryPoint deposit. Default 0.001 ETH: accounts with automation
   * keys are meant to be sponsored and hold no ETH. Above it enroll fails with
   * `AUTOMATION_ACCOUNT_FUNDED` and an automation publish logs a warning. Raise it to enroll an
   * account that holds ETH on purpose, such as one paying its own gas with `payment: { gas: 'user' }`.
   */
  maxAutomationExposureWei?: bigint
  /**
   * Most gas one publish transaction may use. Default 16,000,000. A larger publish fails with
   * `PUBLISH_TOO_LARGE` before anything is sent. A chain's block gas limit still applies above it.
   */
  maxPublishGas?: bigint
  /**
   * How long, in milliseconds, the publish chain client waits for each RPC request before it gives
   * up (and retries, as viem does). Default viem's 10,000. A publish whose gas estimate times out
   * on every try fails with `PublishGasError` `GAS_ESTIMATE_UNAVAILABLE` before sending, so raise it
   * for a node that estimates large publishes slowly.
   */
  rpcTimeoutMs?: number
  /**
   * Most a publish may upload, summed over its files, in bytes. Default 100 MiB; `Infinity` turns
   * the limit off. A larger publish fails with `UploadTooLargeError` before reading any file.
   */
  maxUploadBytes?: number
  /**
   * Above this many upload bytes (default 25 MiB) a publish fails with `UploadNeedsConfirmError`
   * unless it is given `confirmUpload: true`. It also asks when the publish would use over a quarter
   * of the device's memory. `Infinity` never asks; the estimate's `memory.risk` still reports it.
   */
  confirmUploadAboveBytes?: number
  /** Uplink speed used for upload time estimates. Default 5 Mbit/s. */
  uplinkBitsPerSecond?: number
}

/** Options passed at createPublish time. Signers here override config fallbacks. */
export interface CreatePublishOptions {
  /** `patch` (default): pending properties only. `new_version`: new Version attestation + all properties. */
  publishMode?: import('./types').PublishMode
  /**
   * Sign DataItems (wallet flow). This or `dataItemSigner` is needed unless the config sets one.
   * Use each upload's `tags` when building the signed DataItem.
   */
  signDataItems?: (
    uploads: import('./services/publish/helpers/getPublishUploadData').PublishUploadData[]
  ) => Promise<ArweaveDataItemInfoResult[]>
  /** Signer for DataItems (backend/script flow). */
  dataItemSigner?: ethers.Wallet | import('./helpers/seedSigner').SeedSigner
  /**
   * Extra tags for this publish only, appended after {@link PublishConfig.arweaveUploadTags}.
   * Resolved order: `[...initPublishTags, ...theseTags]`.
   */
  arweaveUploadTags?: TransactionTag[]
  /**
   * Default for Html embedded data-URI handling when a property does not set `htmlEmbeddedDataUriPolicy`.
   * Default: `materialize`.
   */
  htmlEmbeddedDataUriPolicy?: import('./types').HtmlEmbeddedDataUriPolicy
  /** Overrides {@link PublishConfig.htmlArweaveRefs} for this publish. */
  htmlArweaveRefs?: import('@seedprotocol/sdk').HtmlArweaveRefs
  /**
   * Called when this publish run succeeds with the resolved Seed/Version/property UID batch.
   * Overrides {@link PublishConfig.onPublished} when both are set. A run restored after a reload or
   * a restart calls {@link PublishConfig.onPublished}: a function isn't saved with the run.
   */
  onPublished?: import('./services/publishedBy').OnPublishedCallback
  /** Overrides {@link PublishConfig.authorizePublish} for this publish. */
  authorizePublish?: import('./authorization').AuthorizePublish
  /** Overrides {@link PublishConfig.maxUploadBytes} for this publish. */
  maxUploadBytes?: number
  /**
   * The user agreed to this publish's upload size: skips `UploadNeedsConfirmError`. It
   * doesn't lift `maxUploadBytes`.
   */
  confirmUpload?: boolean
  /**
   * The host's own id for this publish, such as a job or run id that every try of it shares. Its
   * attestation UserOp is sent under an EntryPoint nonce key derived from it (`publishNonceKey`),
   * so of all the tries, from any process, one can land. Without it the key comes from the
   * attempt, which a new process or a new item doesn't share.
   *
   * Needs a wallet whose sender pins its nonce (`pinsNonceOn`), and a publish through the Seed
   * contract: either missing fails with `PublishNonceKeyError` before anything is uploaded. A key
   * is spent once a UserOp lands under it, reverted or not, and then fails the same way.
   *
   * One key covers a publish split across transactions (ADR 0036): part 1 sends under
   * `publishNonceKey(nonceKey)` and part *k* under `publishNonceKey(nonceKey, k)`, and
   * `findPublishByNonceKey` lists every part that landed. A run that replaces a parked publish of
   * this item takes its count of recorded parts, and its `nonceKey` when this option is left out,
   * so it sends its next part under the next part's key.
   */
  nonceKey?: string
  /**
   * A license offer to attest with this publish (ADR 0039): the offer refers to the root item's
   * Version and goes in the same transaction as the root's property attestations. The license
   * offer schema must be registered on the chain (`ensureLicenseOfferSchema`); without it, or with
   * an invalid offer, the publish fails before anything is uploaded.
   */
  licenseOffer?: import('./services/licenseOffer').LicenseOfferInput
}

/** Internal: module-level config ref set by PublishProvider on mount. */
let configRef: PublishConfig | null = null

/**
 * Internal: Set config ref. Called by PublishProvider on mount or initPublish.
 */
export function setConfigRef(c: PublishConfig | null): void {
  configRef = c
}

/**
 * Internal: Get current config ref. Used by PublishProvider when config is not passed.
 */
export function getConfigRef(): PublishConfig | null {
  return configRef
}

/**
 * `uploadApiBaseUrl` is where uploads and the operator's storage payments go. With operator-paid
 * storage (the default) and a blob store that uses the upload API (`BlobStore.usesUploadApi`) it
 * must be set, or requests would go to `undefined/api/upload/...`.
 * Whenever it is set it must be an absolute http(s) URL, or in a browser a path from the page's
 * origin (`/seed-api`).
 */
export function assertUploadApiBaseUrl(c: Pick<PublishConfig, 'uploadApiBaseUrl' | 'payment' | 'blobStore'>): void {
  const raw = typeof c.uploadApiBaseUrl === 'string' ? c.uploadApiBaseUrl.trim() : ''
  if (!raw) {
    const store = c.blobStore
    // Only an explicit false skips it: a store written before the field existed sends uploads the old way.
    if (store && store.usesUploadApi === false) return
    if ((c.payment?.storage ?? 'operator') === 'operator') {
      throw new Error(
        `initPublish: uploadApiBaseUrl is required (the upload API that stores files on Arweave) because the blob store "${store?.id ?? 'arweave'}" uses it, unless payment.storage is "user".`,
      )
    }
    return
  }
  if (raw.startsWith('/') && !raw.startsWith('//')) return
  let url: URL | undefined
  try {
    url = new URL(raw)
  } catch {
    url = undefined
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new Error(
      `initPublish: uploadApiBaseUrl must be an absolute http(s) URL or a path from the page's origin, got "${c.uploadApiBaseUrl}".`,
    )
  }
}

/**
 * Initialize the publish package. Call once before using PublishManager or other publish APIs.
 * Registers the config and SDK hooks: the publish executor behind `item.publish()`, the
 * revoke executor behind `item.unpublish()`, getPublisherForNewSeeds, etc. Until this runs,
 * `item.publish()` and `item.unpublish()` throw.
 * For React apps, you can alternatively pass config to PublishProvider.
 */
export function initPublish(c: PublishConfig): void {
  if (typeof c.seedDelegateAddress === 'string' && c.seedDelegateAddress.trim() === '') {
    throw new Error('initPublish: seedDelegateAddress is empty; pass false to publish without the Seed delegate.')
  }
  assertPublishPaymentConfig(c)
  assertUploadApiBaseUrl(c)
  // Fail fast on chains without a known EAS deployment and no address overrides.
  const easChain = resolvePublishEasChain(c)
  // Point SDK reads (EAS sync, schema lookups) at the chain we publish to. Throws when
  // SeedConfig.eas.chainId names a different chain.
  configureEasReadChain('publish', { chainId: easChain.chainId, indexerUrl: easChain.indexerUrl })
  setConfigRef(c)
  setGetPublisherForNewSeeds(async () => {
    const wallet = getPublishWallet()
    if (wallet?.publisherAddress) return wallet.publisherAddress
    if (wallet?.signer?.address) return wallet.signer.address
    return undefined
  })
  setPublishExecutor(publishItem)
  setRevokeExecutor(revokeAttestations)
  // Polls every 45 s; one tab is enough (docs/MULTI_TAB.md). Starts on takeover if this tab
  // isn't the leader yet.
  void whenLeaderTab()
    .then(() => import('./services/arweaveL1Finalize/worker'))
    .then((m) => {
      m.startArweaveL1FinalizeWorker()
    })
  setAdditionalSyncAddresses(async () => {
    if (c.useModularExecutor && c.modularAccountModuleContract) {
      return [c.modularAccountModuleContract]
    }
    return []
  })
}

export interface ResolvedPublishConfig extends PublishConfig {
  /**
   * ManagedAccount factory on the publish chain, or undefined when none is known for this chain.
   * Use {@link requireManagedAccountFactoryAddress} where a factory is mandatory.
   */
  thirdwebAccountFactoryAddress: string | undefined
  /** Seed EIP-7702 delegate on the publish chain, or undefined when none is known. */
  seedDelegateAddress: `0x${string}` | undefined
  /** `''` when unset (user-paid storage). */
  uploadApiBaseUrl: string
  /** Resolved verification origin (defaults to uploadApiBaseUrl). */
  arweaveUploadVerificationBaseUrl: string
  /** Resolved GraphQL endpoint for L1 tx resolution (defaults to DEFAULT_ARWEAVE_GRAPHQL_URL). */
  arweaveGraphqlUrl: string
  easContractAddress: string
  schemaRegistryAddress: string
  /** EAS deployment for the publish chain (addresses, indexer and explorer URLs). */
  easChain: EasChainDeployment
  useDirectEas: boolean
  useModularExecutor: boolean
  /** Resolved: defaults to false. */
  autoDeployManagedAccount: boolean
  /**
   * Resolved: when `useModularExecutor` is true, defaults to true unless explicitly false.
   */
  autoDeployEip7702ModularAccount: boolean
  /** Resolved viem chain (defaults to Optimism Sepolia; see `DEFAULT_PUBLISH_CHAIN`). */
  chain: Chain
  /** Resolved account mode for non-Thirdweb senders. */
  accountMode: PublishAccountMode
  /** Resolved Thirdweb wallet settings (defaults applied). */
  thirdweb: ResolvedThirdwebWalletOptions
}

export type ResolvedThirdwebWalletOptions = {
  bundlerUrl: string | undefined
  sponsorGas: boolean
  modularWalletMode: 'EIP7702' | 'EOA'
  authOptions: InAppWalletAuth[]
}

/** Applies defaults to {@link PublishConfig.thirdweb}. */
export function resolveThirdwebWalletOptions(
  config: Pick<PublishConfig, 'thirdweb' | 'payment'> | null | undefined,
): ResolvedThirdwebWalletOptions {
  const tw = config?.thirdweb ?? {}
  return {
    bundlerUrl: tw.bundlerUrl?.trim() || undefined,
    sponsorGas: resolveSponsorGas(config ?? {}),
    modularWalletMode: tw.modularWalletMode ?? 'EIP7702',
    authOptions: [...(tw.authOptions ?? DEFAULT_IN_APP_AUTH_OPTIONS)],
  }
}

/**
 * Returns the resolved publish config: defaults, env-driven fields, and
 * {@link ResolvedPublishConfig.autoDeployEip7702ModularAccount}.
 *
 * Reads the ref set by {@link initPublish} or {@link PublishProvider} with a `config` prop.
 * **Throws** if publish has not been initialized (same error as other publish APIs).
 */
export function getPublishConfig(): ResolvedPublishConfig {
  const config = configRef
  if (!config) {
    throw new Error(
      '@seedprotocol/publish: Call initPublish() or ensure PublishProvider is mounted with config before using the publish package'
    )
  }
  const uploadApiBaseUrl = config.uploadApiBaseUrl ?? ''
  const arweaveUploadVerificationBaseUrl = config.arweaveUploadVerificationBaseUrl ?? uploadApiBaseUrl
  const arweaveGraphqlUrl = config.arweaveGraphqlUrl ?? DEFAULT_ARWEAVE_GRAPHQL_URL
  const useModularExecutor = config.useModularExecutor ?? false
  const chain = config.chain ?? DEFAULT_PUBLISH_CHAIN
  const easChain = resolvePublishEasChain(config)
  const accountMode: PublishAccountMode =
    config.accountMode ?? (config.bundlerUrl ? 'eip7702' : 'eoa')
  return {
    ...config,
    thirdwebAccountFactoryAddress:
      config.managedAccountFactoryAddress ?? MANAGED_ACCOUNT_FACTORY_ADDRESSES[chain.id],
    seedDelegateAddress:
      config.seedDelegateAddress === false
        ? undefined
        : ((config.seedDelegateAddress as `0x${string}` | undefined) ?? SEED_DELEGATE_ADDRESSES[chain.id]),
    easContractAddress: easChain.easContractAddress,
    schemaRegistryAddress: easChain.schemaRegistryAddress,
    easChain,
    useDirectEas: config.useDirectEas ?? false,
    useModularExecutor,
    uploadApiBaseUrl,
    arweaveUploadVerificationBaseUrl,
    arweaveGraphqlUrl,
    autoDeployManagedAccount: config.autoDeployManagedAccount ?? false,
    autoDeployEip7702ModularAccount: resolveAutoDeployEip7702ModularAccount(config, useModularExecutor),
    chain,
    accountMode,
    thirdweb: resolveThirdwebWalletOptions(config),
  }
}

/**
 * EAS deployment for the configured chain, with {@link PublishConfig.easContractAddress} /
 * {@link PublishConfig.schemaRegistryAddress} overrides applied.
 */
export function resolvePublishEasChain(config: PublishConfig): EasChainDeployment {
  const chain = config.chain ?? DEFAULT_PUBLISH_CHAIN
  try {
    return resolveEasChainDeployment(chain.id, {
      name: chain.name,
      easContractAddress: config.easContractAddress as `0x${string}` | undefined,
      schemaRegistryAddress: config.schemaRegistryAddress as `0x${string}` | undefined,
    })
  } catch (error) {
    throw new Error(
      `@seedprotocol/publish: ${chain.name} (chain ${chain.id}) has no known EAS deployment. Pass easContractAddress and schemaRegistryAddress in initPublish / PublishProvider config.`,
      { cause: error },
    )
  }
}

/** ManagedAccount factory for the publish chain; throws when none is configured. */
export function requireManagedAccountFactoryAddress(): string {
  const { thirdwebAccountFactoryAddress, chain } = getPublishConfig()
  if (!thirdwebAccountFactoryAddress) {
    throw new Error(
      `@seedprotocol/publish: no ManagedAccount factory is known for ${chain.name} (chain ${chain.id}). Pass managedAccountFactoryAddress in publish config, or use the EOA / direct EAS path.`,
    )
  }
  return thirdwebAccountFactoryAddress
}

/** @internal Exported for unit tests. */
export function resolveAutoDeployEip7702ModularAccount(
  config: PublishConfig,
  useModularExecutor: boolean,
): boolean {
  if (config.autoDeployEip7702ModularAccount === true) return true
  if (config.autoDeployEip7702ModularAccount === false) return false
  return useModularExecutor
}
