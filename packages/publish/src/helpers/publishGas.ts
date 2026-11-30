import { BaseError, parseEther, type Address, type Hex } from 'viem'
import { getPublishPublicClient } from './chainClient'
import { ManagedAccountPublishError, PublishGasError } from '../errors'
import { maxPublishGas } from './publishSize'
import type { SeedTxRequest } from './seedSigner'

/** Headroom on the estimate, in basis points: state can change between estimate and inclusion. */
export const PUBLISH_GAS_HEADROOM_BPS = 13_000n

const errorText = (err: unknown) =>
  err instanceof BaseError ? `${err.shortMessage} ${err.details} ${err.message}` : String(err)
/** Geth and most nodes say "insufficient funds"; Hardhat says "doesn't have enough funds". */
const isInsufficientFunds = (err: unknown): boolean =>
  /insufficient funds|insufficient balance|doesn't have enough funds/i.test(errorText(err))
/** The call itself reverts: the send's simulation names the reason before anything is sent. */
const isRevert = (err: unknown): boolean => /execution reverted|\breverted\b/i.test(errorText(err))
/** The node ran the call out of gas at the most it allows: its cap, or what the balance pays for. */
const exceedsAllowance = (err: unknown): boolean => /gas required exceeds allowance/i.test(errorText(err))

/**
 * A gas estimate with headroom; `'over_cap'` when the node runs the call out of gas at the most it
 * allows, even with a funded sender; `'reverted'` when the call reverts, which the send's simulation
 * reports with its reason.
 */
export type PublishGasEstimate = bigint | 'over_cap' | 'reverted'

/**
 * The state override for `from`: a balance (an unfunded sender on OP chains, which charge the L1 data
 * fee up front) and code (a delegate it hasn't delegated to yet), as one entry.
 */
function accountOverride(
  from: string,
  { withBalance, codeOverride }: { withBalance: boolean; codeOverride?: Hex },
): { stateOverride?: [{ address: Address; balance?: bigint; code?: Hex }] } {
  if (!withBalance && !codeOverride) return {}
  return {
    stateOverride: [
      {
        address: from as Address,
        ...(withBalance && { balance: parseEther('1000') }),
        ...(codeOverride && { code: codeOverride }),
      },
    ],
  }
}

const withHeadroom = (gas: bigint) => (gas * PUBLISH_GAS_HEADROOM_BPS) / 10_000n
const lower = (a: bigint, b: bigint) => (a < b ? a : b)

/**
 * The most gas one publish transaction may use: {@link maxPublishGas}, or the block gas limit when
 * that is lower. A failed block read keeps the configured limit.
 */
export async function publishGasCeiling(): Promise<bigint> {
  let blockGasLimit: bigint | undefined
  try {
    blockGasLimit = (await getPublishPublicClient().getBlock()).gasLimit
  } catch {
    blockGasLimit = undefined
  }
  return blockGasLimit === undefined ? maxPublishGas() : lower(maxPublishGas(), blockGasLimit)
}

/**
 * `tx`'s gas estimate from `from`, plus {@link PUBLISH_GAS_HEADROOM_BPS}. An unfunded sender is
 * estimated again with a balance override: OP chains charge the L1 data fee up front, as in
 * simulateCallFromAccount. "gas required exceeds allowance" can mean a low balance too, so it is
 * estimated again the same way, and is `'over_cap'` only when that fails the same way.
 * `codeOverride` runs that code at `from`: the Seed delegate's, for an EOA that delegates to it on
 * this send (ADR 0040).
 * @throws PublishGasError `GAS_ESTIMATE_UNAVAILABLE` when the estimate can't be made for any other
 *   reason than a revert (a timeout, a rate limit, an error the node words its own way), with that error as
 *   `cause`. Nothing has been sent: a limit guessed without the node's estimate can be below the
 *   real cost, and a transaction sent with it reverts and still pays for its gas.
 */
export async function estimatePublishGas(
  from: string,
  tx: SeedTxRequest,
  { codeOverride }: { codeOverride?: Hex } = {},
): Promise<PublishGasEstimate> {
  const estimate = (withBalance: boolean) =>
    getPublishPublicClient().estimateGas({
      account: from as Address,
      to: tx.to,
      data: tx.data,
      value: tx.value,
      ...accountOverride(from, { withBalance, codeOverride }),
    })
  try {
    return withHeadroom(await estimate(false))
  } catch (err) {
    if (!isInsufficientFunds(err) && !exceedsAllowance(err)) {
      if (isRevert(err)) return 'reverted'
      throw estimateUnavailable(from, err)
    }
  }
  try {
    return withHeadroom(await estimate(true))
  } catch (err) {
    if (exceedsAllowance(err)) return 'over_cap'
    if (isRevert(err)) return 'reverted'
    throw estimateUnavailable(from, err)
  }
}

const estimateUnavailable = (from: string, cause: unknown) =>
  new PublishGasError(
    "The node couldn't estimate this publish transaction's gas; nothing was sent. Retry, or give the publish RPC longer with PublishConfig.rpcTimeoutMs.",
    'GAS_ESTIMATE_UNAVAILABLE',
    from,
    cause,
  )

/**
 * The gas limit to send `tx` from `from` with: {@link estimatePublishGas}, which throws
 * `GAS_ESTIMATE_UNAVAILABLE` when the estimate can't be made; a reverting estimate throws it too. An estimate over {@link publishGasCeiling}, or over the node's
 * own cap (`'over_cap'`), throws `PUBLISH_TOO_LARGE` before anything is sent; the part was fitted
 * to the ceiling already, so this is the last check. Call it after the transaction's simulation passed: a revert here is not
 * reported as one.
 */
export async function publishGasLimit(
  from: string,
  tx: SeedTxRequest,
  options: { codeOverride?: Hex } = {},
): Promise<bigint> {
  const gas = await estimatePublishGas(from, tx, options)
  if (gas === 'reverted') {
    // The simulation before this passed, so the node's state moved or it disagrees with itself.
    throw estimateUnavailable(from, new Error('The gas estimate reverted after the simulation passed.'))
  }
  if (gas === 'over_cap') {
    throw new ManagedAccountPublishError(
      'This transaction needs more gas than the node allows for one transaction; nothing was sent.',
      'PUBLISH_TOO_LARGE',
      from,
    )
  }
  const limit = await publishGasCeiling()
  if (gas > limit) {
    throw new ManagedAccountPublishError(
      `This transaction needs about ${gas} gas, over the limit of ${limit}; nothing was sent.`,
      'PUBLISH_TOO_LARGE',
      from,
    )
  }
  return gas
}
