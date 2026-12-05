import { getPublishWallet, onPublishAddressChange, publishesAs } from '~/helpers/publishWalletRegistry'
import { isPublishWallet, type PublishWallet } from '~/helpers/seedSigner'
import { getPublishManagerRef } from '~/services/publishManager/publishManagerRef'
import { forgetRestoredRunId } from '~/services/publishManager/actors/restoredRunIds'
import type { PublishMachineContext } from '../../../types'

type AttestingContext = Pick<PublishMachineContext, 'address' | 'wallet' | 'account' | 'walletFromRegistry'>

/**
 * The wallet a run attests with (#89, ADR 0038), or `undefined` when it may send nothing.
 *
 * A wallet the host passed the run itself (`createPublish`'s or `retryAttestations`' account) is
 * used as given. Otherwise the run attests with the registered publish wallet: the one it took when
 * it started, or any that publishes as the run's address ({@link publishesAs}). A run restored from
 * its row has no wallet of its own, since none survives the row.
 */
export function attestingWallet(context: AttestingContext): PublishWallet | undefined {
  const own = [context.wallet, context.account].find(isPublishWallet)
  if (own && !context.walletFromRegistry) return own
  const registered = getPublishWallet()
  if (!registered) return undefined
  if (registered === own || publishesAs(registered, context.address)) return registered
  return undefined
}

/** How long a restored run waits to be handed to the publish manager before it gives up. */
const PENDING_HANDOVER_MS = 10_000

/** Resolves on the next change of the addresses the registered wallet publishes as; rejects on abort. */
function nextPublishAddressChange(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const done = () => {
      unsubscribe()
      signal.removeEventListener('abort', aborted)
    }
    const aborted = () => {
      done()
      reject(signal.reason)
    }
    const unsubscribe = onPublishAddressChange(() => {
      done()
      resolve()
    })
    signal.addEventListener('abort', aborted, { once: true })
  })
}

/**
 * The wallet the attestation sends with, once there is one ({@link attestingWallet}). Until then,
 * the run is stopped with its row `in_progress` and its lock let go, and the publish resumes from
 * the row in whichever tab's wallet publishes as its address (`leaveForWallet`). Without Web Locks
 * the run waits here instead. Either way nothing is sent.
 *
 * An actor run outside the publish manager has no row to resume from: its context's wallets are used
 * as they are, and this resolves `undefined`. A run restored from its row that the manager doesn't
 * hold yet (restore or takeover still handing it over) is asked about again shortly.
 * The wallet is chosen once, before the first send; the run sends every part with it.
 */
export async function walletForAttestation(
  context: AttestingContext & Pick<PublishMachineContext, 'item' | 'publishRunId'>,
  signal: AbortSignal,
): Promise<PublishWallet | undefined> {
  // The state change that started this actor is saved first (subscribe asks once the transition
  // ends), so the manager stops a run it has already recorded.
  await Promise.resolve()
  const startedAt = Date.now()
  for (;;) {
    if (signal.aborted) throw signal.reason
    const wallet = attestingWallet(context)
    if (wallet) return wallet
    const seedLocalId = context.item?.seedLocalId
    const leave = seedLocalId ? getPublishManagerRef()?.leaveForWallet(seedLocalId, context.publishRunId) : undefined
    // An actor run outside the publish manager isn't checked.
    if (leave === undefined || leave === 'not_held') return undefined
    if (leave === 'pending') {
      // Restored from its row, and not handed to the manager yet (restore or takeover still ending).
      // A restore that failed partway never hands it over: give up, sending nothing, and park.
      if (Date.now() - startedAt > PENDING_HANDOVER_MS) {
        forgetRestoredRunId(context.publishRunId)
        throw new Error(
          `The publish of ${seedLocalId} was restored but never handed to the publish manager; nothing was sent. Reload to restore it again.`,
        )
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
      continue
    }
    if (leave === 'left') {
      // The manager stops this run; nothing here runs again.
      return new Promise<never>((_, reject) => {
        if (signal.aborted) reject(signal.reason)
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    }
    await nextPublishAddressChange(signal)
  }
}
