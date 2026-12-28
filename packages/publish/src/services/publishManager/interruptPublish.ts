import { BaseDb } from '@seedprotocol/sdk'
import { markInProgressPublishInterrupted } from './actors/savePublish'
import { decidePublishLock, releasePublishLock } from './publishLocks'

/**
 * Marks the seed's row `interrupted`, then lets its publish lock go: a tab queued for the lock
 * (takeover.ts) reads the row when granted, and would resume a publish it still read as in progress.
 * A Publish meanwhile waits for the release (decidePublishLock) rather than keep this hold.
 * `keepLock` leaves the lock with a Publish of the seed that is starting.
 */
export async function interruptPublish(seedLocalId: string, { keepLock = false } = {}): Promise<void> {
  await decidePublishLock(
    seedLocalId,
    markInProgressPublishInterrupted(seedLocalId)
      .catch((error) => {
        // With no database yet, restore marks the row once there is one (stopsBeforeRun.ts).
        if (!BaseDb.isAppDbReady()) return
        console.warn(
          `[stopPublish] Failed to mark publish_processes row interrupted for "${seedLocalId}":`,
          error,
        )
      })
      .finally(() => {
        if (!keepLock) releasePublishLock(seedLocalId)
      }),
  )
}
