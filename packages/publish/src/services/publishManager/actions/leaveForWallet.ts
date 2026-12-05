import type { AnyActorRef } from 'xstate'
import { enqueueActions } from 'xstate'
import { stopScopedOrStandaloneChild } from './stopScopedOrStandaloneChild'
import { getPersistableSnapshot } from './requestSavePublish'
import { writePublishSnapshot } from '../actors/savePublish'
import { decidePublishLock, releasePublishLock } from '../publishLocks'
import { watchForTakeover } from '../takeover'
import { waitForWallet, walletPublishesAs } from '../walletWait'

/**
 * Stops a run that was about to attest with a wallet that doesn't publish as its address, or with
 * none (#89, ADR 0038), as a takeover by the wrong wallet leaves one: the row stays `in_progress`
 * and the lock goes, so a tab whose wallet publishes as that address takes the publish over, and
 * this tab queues for it again when its own wallet comes to (walletWait.ts).
 */
export const leaveForWallet = enqueueActions(({ context, event, enqueue, self }) => {
  const { seedLocalId } = event as unknown as { seedLocalId: string }
  const run = context.publishProcesses.get(seedLocalId) as AnyActorRef | undefined
  if (!run) return
  const address = (run.getSnapshot() as { context?: { address?: unknown } }).context?.address
  // The state it stopped in: restore parks it there, and the retry reconciles before it sends.
  const persisted = getPersistableSnapshot(run)

  stopScopedOrStandaloneChild(self, run, enqueue)
  const subscription = context.subscriptions.get(seedLocalId)
  if (subscription) stopScopedOrStandaloneChild(self, subscription as AnyActorRef, enqueue)
  enqueue.assign(({ context }) => {
    const publishProcesses = new Map(context.publishProcesses)
    publishProcesses.delete(seedLocalId)
    const subscriptions = new Map(context.subscriptions)
    subscriptions.delete(seedLocalId)
    return { ...context, publishProcesses, subscriptions }
  })

  // The lock goes once the row holds that state: a tab granted it reads the row. A Publish in this
  // tab meanwhile waits for the release (decidePublishLock) rather than keep this hold.
  void decidePublishLock(
    seedLocalId,
    writePublishSnapshot(seedLocalId, persisted)
      .catch((error) => {
        console.warn(`[leaveForWallet] Failed to save the publish of "${seedLocalId}" before letting it go:`, error)
      })
      .finally(() => {
        // Noted before the lock goes: a listener told of the release may switch the wallet at once.
        waitForWallet(seedLocalId, address)
        releasePublishLock(seedLocalId)
        // A wallet registered while the row was written changed nothing the wait heard.
        if (walletPublishesAs(address)) watchForTakeover(seedLocalId)
      }),
  )
})
