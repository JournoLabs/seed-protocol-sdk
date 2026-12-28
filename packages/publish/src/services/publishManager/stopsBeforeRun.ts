import { getPublishWallet, onPublishAddressChange, publishAddressesOf } from '~/helpers/publishWalletRegistry'

/**
 * Stops sent for a publish that has no run in this tab yet: a saved one restore hasn't started, or
 * a Publish still on its way to the manager. The manager can only stop runs it holds, so restore
 * and `createPublish` check here before they start one.
 */

const stoppedSeeds = new Set<string>()
let allStopped = false

/** Stops sent, by seed and for all of them, counted so a caller can tell whether one came since. */
const stopCounts = new Map<string, number>()
let stopAllCount = 0

/**
 * How many stops have reached the seed. A Publish helper reads it on entry, and a different count
 * when its run would start means the user stopped it while it looked up the wallet.
 */
export function stopsSoFar(seedLocalId: string): number {
  return (stopCounts.get(seedLocalId) ?? 0) + stopAllCount
}

/** A `createPublish` call that hasn't started its run. */
export type PublishStart = { seedLocalId: string; stopped: boolean }
const starting = new Set<PublishStart>()

/** `stopsBefore`: {@link stopsSoFar} when the Publish was asked for, if that was earlier than now. */
export function beginPublishStart(seedLocalId: string, stopsBefore = stopsSoFar(seedLocalId)): PublishStart {
  const start = { seedLocalId, stopped: stopsSoFar(seedLocalId) !== stopsBefore }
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
  stopCounts.set(seedLocalId, (stopCounts.get(seedLocalId) ?? 0) + 1)
  for (const start of starting) if (start.seedLocalId === seedLocalId) start.stopped = true
  if (forRestore) stoppedSeeds.add(seedLocalId)
}

/** Notes a `stopAll`; `forRestore` while restore may still start saved publishes. */
export function noteStopAll(forRestore: boolean): void {
  stopAllCount++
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
