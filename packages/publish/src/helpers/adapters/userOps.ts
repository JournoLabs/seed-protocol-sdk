import type { Hash, Hex } from 'viem'
import { ManagedAccountPublishError, PublishGasError } from '../../errors'
import { userOpFailureError } from '../describeRevert'
import { pinnedNonce } from '../pinnedNonce'
import type { SeedTxRequest } from '../seedSigner'
import { redactServiceUrl, unreachableUserOpError, type UserOpPhase } from '../serviceUnreachable'
import { classifySponsorFailure, sameUrl, type SponsorFailure } from './sponsorDecline'

/**
 * Headroom on the bundler's callGasLimit, in basis points (1.2x). The bundler's estimate tracks
 * gas used, but the call needs more than that while it runs: refunds are only credited when the
 * transaction ends, and each nested call (EntryPoint → account → executor → EAS) holds back 1/64.
 * EntryPoint v0.6 charges only for gas used, so unused headroom costs nothing.
 */
export const CALL_GAS_HEADROOM_BPS = 12_000n

export type FeesPerGas = { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }

/**
 * Fee estimate for a UserOp. Asks the bundler with `pimlico_getUserOperationGasPrice` (Pimlico and
 * its Alto bundler answer it, and reject lower fees), and falls back to `fallback` (the chain's own
 * estimate) when it gets no price. Only a JSON-RPC "method not found" (-32601) stops this estimator
 * asking again; an HTTP error, a network error or another answer falls back for that one call.
 */
export function bundlerFeesPerGas(
  bundlerUrl: string,
  fallback: () => Promise<FeesPerGas>,
): () => Promise<FeesPerGas> {
  let hasPimlicoMethod = true
  return async () => {
    if (hasPimlicoMethod) {
      const answer = await pimlicoGasPrice(bundlerUrl)
      if (answer === 'unsupported') hasPimlicoMethod = false
      else if (answer) return answer
    }
    return fallback()
  }
}

const JSON_RPC_METHOD_NOT_FOUND = -32601

async function pimlicoGasPrice(bundlerUrl: string): Promise<FeesPerGas | 'unsupported' | undefined> {
  let body:
    | { result?: { fast?: { maxFeePerGas: Hex; maxPriorityFeePerGas: Hex } }; error?: { code?: number } }
    | undefined
  try {
    const res = await fetch(bundlerUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'pimlico_getUserOperationGasPrice', params: [] }),
    })
    body = await res.json().catch(() => undefined)
  } catch {
    return undefined
  }
  if (body?.error?.code === JSON_RPC_METHOD_NOT_FOUND) return 'unsupported'
  const fast = body?.result?.fast
  if (!fast) return undefined
  return { maxFeePerGas: BigInt(fast.maxFeePerGas), maxPriorityFeePerGas: BigInt(fast.maxPriorityFeePerGas) }
}

type Calls = { calls: { to: Hex; data: Hex; value: bigint }[] }
type Nonce = { nonce?: bigint }
type Gas = { callGasLimit: bigint; verificationGasLimit: bigint; preVerificationGas: bigint }

/** The smart-account client methods a send uses (permissionless `createSmartAccountClient`). */
export type UserOpClient = {
  estimateUserOperationGas(args: Calls & Nonce): Promise<Gas>
  sendUserOperation(args: Calls & Nonce & Partial<Gas>): Promise<Hash>
  waitForUserOperationReceipt(args: { hash: Hash }): Promise<UserOpReceiptLike>
}

/** The URLs a UserOp send talks to. `paymasterUrl` only when a paymaster is asked. */
export type UserOpServices = { bundlerUrl: string; rpcUrl?: string; paymasterUrl?: string }

/**
 * A `.catch` handler per phase of a send: throws `PublishServiceUnreachableError` when a request to
 * `services` got no response, saying whether the bundler had taken the UserOp, else the error itself.
 */
export function codedUserOpErrors(services: UserOpServices): (phase: UserOpPhase) => (err: unknown) => never {
  return (phase) => (err) => {
    throw unreachableUserOpError(err, { ...services, phase }) ?? err
  }
}

/**
 * The error for a sponsored send the paymaster stopped, before the bundler took the UserOp:
 * `SPONSOR_UNREACHABLE`, or `SPONSOR_DECLINED` with `declinedHint` ending its message.
 */
export function sponsorGasError(
  failure: SponsorFailure,
  { paymasterUrl, sender, cause, declinedHint }: { paymasterUrl: string; sender: string; cause: unknown; declinedHint?: string },
): PublishGasError {
  if (failure === 'unreachable') {
    return new PublishGasError(
      `The paymaster at ${redactServiceUrl(paymasterUrl)} couldn't be reached, so ${sender}'s publish wasn't sent.`,
      'SPONSOR_UNREACHABLE',
      sender,
      cause,
    )
  }
  return new PublishGasError(
    `The paymaster declined to sponsor ${sender}'s publish${failure === 'deposit_low' ? ' (its deposit is too low)' : ''}.` +
      (declinedHint ? ` ${declinedHint}` : ''),
    'SPONSOR_DECLINED',
    sender,
    cause,
  )
}

/**
 * Sends `tx` as a UserOp with `callGasLimit` raised by {@link CALL_GAS_HEADROOM_BPS} over the
 * bundler's estimate, or to `tx.gas` when that is larger. The limits are set before the paymaster
 * is asked for its data, so a paymaster that signs them signs the raised ones.
 *
 * @returns the bundle transaction's hash
 * @throws ManagedAccountPublishError when the UserOp fails inside a successful bundle
 * @throws PublishGasError when the paymaster refuses or can't be reached. Only with a `paymasterUrl`
 *   other than `bundlerUrl`: on one URL its errors can't be told from the bundler's.
 * @throws PublishServiceUnreachableError when a request to `services` got no response, saying
 *   whether the bundler had taken the UserOp
 */
export async function sendUserOpWithHeadroom(
  client: UserOpClient,
  tx: SeedTxRequest,
  sender: string,
  services: UserOpServices,
): Promise<Hex> {
  const coded = codedUserOpErrors(services)
  const { bundlerUrl, paymasterUrl } = services
  const ownPaymaster = paymasterUrl !== undefined && !sameUrl(paymasterUrl, bundlerUrl) ? paymasterUrl : undefined
  // The gas estimate asks the paymaster for stub data, so it can fail there too.
  const sponsorCoded = (phase: 'beforeSend' | 'send') => (err: unknown): never => {
    const failure = ownPaymaster && classifySponsorFailure(err, { paymasterUrl: ownPaymaster, bundlerUrl })
    if (ownPaymaster && failure) throw sponsorGasError(failure, { paymasterUrl: ownPaymaster, sender, cause: err })
    return coded(phase)(err)
  }
  const calls = [{ to: tx.to, data: tx.data, value: tx.value ?? 0n }]
  const nonce = tx.nonceKey === undefined ? {} : { nonce: pinnedNonce(tx.nonceKey) }
  const estimate = await client.estimateUserOperationGas({ calls, ...nonce }).catch(sponsorCoded('beforeSend'))
  const raised = (estimate.callGasLimit * CALL_GAS_HEADROOM_BPS) / 10_000n
  const hash = await client
    .sendUserOperation({
      calls,
      ...nonce,
      ...estimate,
      callGasLimit: tx.gas != null && tx.gas > raised ? tx.gas : raised,
    })
    .catch(sponsorCoded('send'))
  const receipt = await client.waitForUserOperationReceipt({ hash }).catch(coded('receipt'))
  return assertUserOpSucceeded(receipt, sender)
}

export type UserOpReceiptLike = { success: boolean; reason?: string; receipt: { transactionHash: Hash } }

/**
 * Returns the transaction hash of a successful UserOp, and throws for a failed one. The
 * bundle transaction itself succeeds when a UserOp in it fails, so its receipt alone would
 * pass a failed publish off as a success.
 * @throws ManagedAccountPublishError `USEROP_REVERTED` or `USEROP_FAILED_NO_REASON`
 * @internal Exported for unit tests.
 */
export function assertUserOpSucceeded(receipt: UserOpReceiptLike, sender?: string): Hex {
  const txHash = receipt.receipt.transactionHash as Hex
  if (receipt.success) return txHash
  const reason = receipt.reason
  if (reason && !/^0x[0-9a-f]*$/i.test(reason)) {
    throw new ManagedAccountPublishError(
      `The publish UserOp in transaction ${txHash} failed: ${reason}`,
      'USEROP_REVERTED',
      sender,
    )
  }
  throw userOpFailureError({ txHash, revertData: reason as Hex | undefined, sender })
}
