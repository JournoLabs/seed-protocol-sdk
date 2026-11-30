import { size, type Hex } from 'viem'
import { getPublishConfig } from '../config'
import { ManagedAccountPublishError } from '../errors'

/** Default {@link PublishConfig.maxPublishGas}: below the 16.7M per-transaction cap of EIP-7825. */
export const PUBLISH_MAX_GAS = 16_000_000n
/** Below the 131,072 bytes nodes accept in a transaction, leaving room for a UserOp's wrapping. */
export const PUBLISH_MAX_CALLDATA_BYTES = 120_000

/**
 * What EAS pays to store one byte of attestation data, to store one attestation, and to create a
 * seed with its version. Measured on the OP Sepolia fork (`splitPublish.stack.test.ts`): an author
 * with one 96-byte property attestation costs 576,301 gas and these count 558,160. PermaPress's
 * 15-seed, 52-attestation, 9,344-byte part counts 95% of its estimate. Keep them under the real
 * cost: `assertPublishFits` refuses on them with no RPC call.
 */
const GAS_PER_ATTESTED_BYTE = 710n
const GAS_PER_ATTESTATION = 140_000n
const GAS_PER_NEW_PAIR = 350_000n

const ZERO_UID = `0x${'0'.repeat(64)}`

/** Stands in for an Arweave transaction id before the upload: every id is 43 characters. */
export const PLACEHOLDER_ARWEAVE_TX_ID = 'A'.repeat(43)

type SizedRequest = {
  localId?: string
  seedUid?: string
  listOfAttestations?: Array<{ data?: Array<{ data?: string }> }>
}

export function maxPublishGas(): bigint {
  return getPublishConfig().maxPublishGas ?? PUBLISH_MAX_GAS
}

function attestationCount(request: SizedRequest): number {
  let count = 0
  for (const attestation of request.listOfAttestations ?? []) count += attestation.data?.length ?? 0
  return count
}

function attestedBytes(request: SizedRequest): number {
  let bytes = 0
  for (const attestation of request.listOfAttestations ?? []) {
    for (const entry of attestation.data ?? []) bytes += size((entry.data ?? '0x') as Hex)
  }
  return bytes
}

/**
 * The least gas `requests` can cost when sent in one transaction: a little under the node's
 * estimate, so a publish over it is over for certain and needs no RPC call to say so.
 * `newPairs: false` is for a transaction that attests properties only.
 */
export function localPublishGas(requests: readonly SizedRequest[], options?: { newPairs?: boolean }): bigint {
  let gas = 0n
  for (const request of requests) {
    gas += BigInt(attestedBytes(request)) * GAS_PER_ATTESTED_BYTE
    gas += BigInt(attestationCount(request)) * GAS_PER_ATTESTATION
    const createsSeed = !request.seedUid || request.seedUid === ZERO_UID
    if (createsSeed && options?.newPairs !== false) gas += GAS_PER_NEW_PAIR
  }
  return gas
}

function largestRequests(requests: readonly SizedRequest[]): string {
  return requests
    .map((request, index) => ({ name: request.localId ?? `request ${index}`, bytes: attestedBytes(request) }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 3)
    .map(({ name, bytes }) => `${name} (${bytes} bytes)`)
    .join(', ')
}

/**
 * Refuses a publish too large for one transaction, with no RPC call. Run it before the simulation:
 * a node may reject oversized calldata with an error that names nothing.
 *
 * @throws ManagedAccountPublishError `PUBLISH_TOO_LARGE`
 */
export function assertPublishFits(
  from: string,
  requests: readonly SizedRequest[],
  options?: { calldata?: Hex; newPairs?: boolean },
): void {
  const refuse = (reason: string) =>
    new ManagedAccountPublishError(
      `This transaction ${reason}; nothing was sent. Largest: ${largestRequests(requests)}.`,
      'PUBLISH_TOO_LARGE',
      from,
    )
  const calldataBytes = options?.calldata ? size(options.calldata) : 0
  if (calldataBytes > PUBLISH_MAX_CALLDATA_BYTES) {
    throw refuse(`is ${calldataBytes} bytes of calldata, over the limit of ${PUBLISH_MAX_CALLDATA_BYTES}`)
  }
  const gas = localPublishGas(requests, options)
  const limit = maxPublishGas()
  if (gas > limit) throw refuse(`needs at least ${gas} gas, over the limit of ${limit}`)
}
