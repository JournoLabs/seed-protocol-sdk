import { beforeDbClose } from '@seedprotocol/sdk'
import { interruptPublish } from './interruptPublish'
import { isStoppedBeforeRestore } from './stopsBeforeRun'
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
  if (watching) return
  watching = true
  void waitForDb(Infinity, restorePollMs(), () => waiting.size === 0).then(() => {
    watching = false
    return interruptWaiting()
  })
}

async function interruptWaiting(): Promise<void> {
  const seeds = [...waiting].filter(isStoppedBeforeRestore)
  waiting.clear()
  await Promise.all(seeds.map(interruptPublish))
}

// A process can open the database and stop the client between two polls.
beforeDbClose(interruptWaiting)
