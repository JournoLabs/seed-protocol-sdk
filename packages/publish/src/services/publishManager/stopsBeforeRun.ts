import { getPublishWallet, onPublishAddressChange, publishAddressesOf } from '~/helpers/publishWalletRegistry'

/**
 * Stops sent for a publish that has no run in this tab yet: a saved one restore hasn't started, or
 * a Publish still on its way to the manager. The manager can only stop runs it holds, so restore
 * and `createPublish` check here before they start one.
 */

const stoppedSeeds = new Set<string>()
let allStopped = false

/** A `createPublish` call that hasn't started its run. */
export type PublishStart = { seedLocalId: string; stopped: boolean }
const starting = new Set<PublishStart>()

export function beginPublishStart(seedLocalId: string): PublishStart {
  const start = { seedLocalId, stopped: false }
  starting.add(start)
  return start
}

export function endPublishStart(start: PublishStart): void {
  starting.delete(start)
}

/** Whether a Publish of the seed that no stop has ended is on its way. */
export function isPublishStarting(seedLocalId: string): boolean {
  return [...starting].some((start) => start.seedLocalId === seedLocalId && !start.stopped)
}

/** Notes a `stopPublish`; `forRestore` while restore may still start the seed's saved publish. */
export function noteStop(seedLocalId: string, forRestore: boolean): void {
  for (const start of starting) if (start.seedLocalId === seedLocalId) start.stopped = true
  if (forRestore) stoppedSeeds.add(seedLocalId)
}

/** Notes a `stopAll`; `forRestore` while restore may still start saved publishes. */
export function noteStopAll(forRestore: boolean): void {
  for (const start of starting) start.stopped = true
  if (forRestore) allStopped = true
}

/** Whether `stopPublish` was called for the seed since its last run started, and restore hasn't ended. */
export function isStoppedBeforeRestore(seedLocalId: string): boolean {
  return stoppedSeeds.has(seedLocalId)
}

/** Whether `stopAll` was called before restore ended, and no wallet was registered since. */
export function isAllStoppedBeforeRestore(): boolean {
  return allStopped
}

/** A new run of the seed started: the stop was for the one before it. */
export function forgetStop(seedLocalId: string): void {
  stoppedSeeds.delete(seedLocalId)
}

export function forgetStopsForRestore(): void {
  stoppedSeeds.clear()
  allStopped = false
}

// As after a stopAll that found runs to stop (walletWait.ts), the next wallet resumes its publishes.
onPublishAddressChange(() => {
  if (publishAddressesOf(getPublishWallet()).size > 0) allStopped = false
})
