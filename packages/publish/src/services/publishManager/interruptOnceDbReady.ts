import { BaseDb, beforeDbClose } from '@seedprotocol/sdk'
import { interruptPublish } from './interruptPublish'
import { isPublishStarting, isStoppedBeforeRestore } from './stopsBeforeRun'
import { restorePollMs, waitForDb } from './waitForDb'

/** Seeds stopped before the database was there, in a process whose manager hasn't started. */
const waiting = new Set<string>()
let watching = false

/**
 * {@link interruptPublish} for a stop sent before the database is there: restore would apply it, but
 * this process may never start the manager. A stop that restore applied, or that a new run of the
 * seed made obsolete, is dropped.
 */
export function interruptOnceDbReady(seedLocalId: string): void {
  waiting.add(seedLocalId)
  if (!watching) void watch()
}

async function watch(): Promise<void> {
  watching = true
  while (waiting.size > 0) {
    await waitForDb(Infinity, restorePollMs(), () => waiting.size === 0)
    await interruptWaiting()
  }
  watching = false
}

async function interruptWaiting(): Promise<void> {
  // A client stopped before its database opened keeps them for the next client.init.
  if (!BaseDb.isAppDbReady()) return
  const seeds = [...waiting].filter(isStoppedBeforeRestore)
  waiting.clear()
  // A Publish sent since the stop may hold the lock already, for a run that starts with the manager.
  await Promise.all(seeds.map((seed) => interruptPublish(seed, { keepLock: isPublishStarting(seed) })))
}

// A process can open the database and stop the client between two polls.
beforeDbClose(interruptWaiting)
