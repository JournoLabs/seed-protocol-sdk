import { BaseDb, publishProcesses } from '@seedprotocol/sdk'
import { EventObject, fromCallback } from 'xstate'
import { eq } from 'drizzle-orm'
import { isHoldingPublishLock, releasePublishLock, tryHoldPublishLock } from '../publishLocks'
import { interruptPublish } from '../interruptPublish'
import { isAllStoppedBeforeRestore, isStoppedBeforeRestore } from '../stopsBeforeRun'
import { waitForWallet } from '../walletWait'
import { readPublishRow, startRestoredRun, type RestoredRun } from './restoreRun'
import debug from 'debug'

const logger = debug('seedProtocol:services:PublishManager:actors:restoreFromDb')

const RESTORE_DB_WAIT_MS = 60_000
const RESTORE_DB_POLL_MS = 2_000

function envMs(name: string, fallback: number): number {
  const raw = typeof process !== 'undefined' ? process.env[name] : undefined
  if (raw == null || raw === '') return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

/** Polls with an unref'd timer: a host with no database must still be able to exit. */
async function waitForDb(maxWaitMs: number, pollMs: number, stopped?: () => boolean): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline && !stopped?.()) {
    try {
      if (BaseDb.isAppDbReady() && BaseDb.getAppDb()) return true
    } catch {
      // Db facade not configured yet
    }
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, pollMs)
      ;(timer as { unref?: () => void }).unref?.()
    })
  }
  return false
}

export interface RestoreFromDbInput {
  context: {
    publishProcesses: Map<string, unknown>
    subscriptions: Map<string, unknown>
  }
}

/** What became of restoring this tab's in-progress publishes. */
export type PublishRestoreStatus = {
  /**
   * `dbNotReady`: the database wasn't there in time, so nothing was restored yet; restore runs as
   * soon as it is. `failed`: restore threw, and in-progress publishes are not running here.
   */
  outcome: 'pending' | 'restored' | 'dbNotReady' | 'failed'
  error?: unknown
  /** Seeds whose saved publish can't be read, so it stays in progress and isn't running. */
  unreadableSeedLocalIds?: string[]
}

type RestoreResult = {
  /** Seeds whose in-progress publish another tab runs: this tab takes each over if that tab closes. */
  heldElsewhere?: string[]
  status: PublishRestoreStatus
}

/** Gives the manager a run as soon as it starts, so a stop during restore finds it. */
type HandOver = (seedLocalId: string, run: RestoredRun) => void

async function restorePublishes(
  context: RestoreFromDbInput['context'],
  dbReady: boolean,
  handOver: HandOver,
): Promise<RestoreResult> {
  if (!dbReady) return { status: { outcome: 'dbNotReady' } }

  const db = BaseDb.getAppDb()
  if (!db) return { status: { outcome: 'dbNotReady' } }

  const inProgress = await db
    .select()
    .from(publishProcesses)
    .where(eq(publishProcesses.status, 'in_progress'))

  // Dedupe by seedLocalId, keep latest per seedLocalId (by updatedAt then createdAt)
  const bySeed = new Map<string, (typeof inProgress)[0]>()
  const sorted = [...inProgress].sort(
    (a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0)
  )
  for (const rec of sorted) {
    if (!bySeed.has(rec.seedLocalId)) bySeed.set(rec.seedLocalId, rec)
  }

  const unreadableSeedLocalIds: string[] = []
  const heldElsewhere: string[] = []
  for (const publishProcessRecord of bySeed.values()) {
    if (isStoppedBeforeRestore(publishProcessRecord.seedLocalId)) {
      // Again here, as the stop may have come before the database.
      await interruptPublish(publishProcessRecord.seedLocalId)
      continue
    }
    const read = readPublishRow(publishProcessRecord)
    if (read === 'unreadable') {
      unreadableSeedLocalIds.push(publishProcessRecord.seedLocalId)
      continue
    }
    if (!read) continue
    // Started in this tab while the database was late: that run owns the row.
    if (context.publishProcesses.has(read.seedLocalId)) continue
    // This tab already holds the lock: a run started since (a takeover, or a Publish while a late
    // restore waited for the database) owns it. `context` can be older than that run.
    if (isHoldingPublishLock(read.seedLocalId)) continue
    // Left as stopAll leaves a run: in progress, until a wallet that publishes as its address comes.
    if (isAllStoppedBeforeRestore()) {
      waitForWallet(read.seedLocalId, read.parsed.context?.address)
      continue
    }
    // Another open tab is already running this publish; it keeps it, and this tab takes it over if
    // that tab closes. Checked first: a publish another tab is uploading looks unrestorable here,
    // and must not be marked interrupted.
    if (!(await tryHoldPublishLock(read.seedLocalId))) {
      heldElsewhere.push(read.seedLocalId)
      continue
    }
    // A stop while the lock was asked for may have let it go before this tab had it.
    if (isStoppedBeforeRestore(read.seedLocalId)) {
      await interruptPublish(read.seedLocalId)
      continue
    }
    if (isAllStoppedBeforeRestore()) {
      waitForWallet(read.seedLocalId, read.parsed.context?.address)
      releasePublishLock(read.seedLocalId)
      continue
    }
    await startRestoredRun(read, publishProcessRecord, (run) => handOver(read.seedLocalId, run))
  }
  const status: PublishRestoreStatus = {
    outcome: 'restored',
    ...(unreadableSeedLocalIds.length > 0 ? { unreadableSeedLocalIds } : {}),
  }
  if (isAllStoppedBeforeRestore()) {
    // stopAll also ends the waits for other tabs' locks.
    for (const seedLocalId of heldElsewhere) waitForWallet(seedLocalId)
    return { status }
  }
  return { status, heldElsewhere }
}

function reportRestore(
  sendBack: (event: EventObject & Partial<RestoreResult & RestoredRun> & { seedLocalId?: string }) => void,
  restore: (handOver: HandOver) => Promise<RestoreResult | undefined>,
): void {
  restore((seedLocalId, run) => sendBack({ type: 'PUBLISH_RESUMED', seedLocalId, ...run }))
    .catch((error): RestoreResult => {
      logger('restore failed: %O', error)
      return { status: { outcome: 'failed', error } }
    })
    .then((result) => {
      if (result) sendBack({ type: 'RESTORE_FROM_DB_DONE', ...result })
    })
}

export const restoreFromDb = fromCallback<EventObject, RestoreFromDbInput>(({ sendBack, input }) => {
  // BaseDb is configured by platformClassesInit when client.init() runs.
  // PublishManager starts on module load, which can happen before client.init().
  // Wait for DB to be ready before attempting restore (poll every 2s, up to 60s).
  reportRestore(sendBack, async (handOver) => {
    const dbReady = await waitForDb(
      envMs('SEED_PUBLISH_RESTORE_WAIT_MS', RESTORE_DB_WAIT_MS),
      envMs('SEED_PUBLISH_RESTORE_POLL_MS', RESTORE_DB_POLL_MS),
    )
    return restorePublishes(input.context, dbReady, handOver)
  })
})

/**
 * Runs while the manager is active. When the first restore gave up on the database, it keeps
 * watching and restores once the database is there, whenever that is.
 */
export const restoreWhenDbReady = fromCallback<EventObject, RestoreFromDbInput & { status: PublishRestoreStatus }>(
  ({ sendBack, input }) => {
    if (input.status.outcome !== 'dbNotReady') return
    let stopped = false
    reportRestore(sendBack, async (handOver) => {
      await waitForDb(Infinity, envMs('SEED_PUBLISH_RESTORE_POLL_MS', RESTORE_DB_POLL_MS), () => stopped)
      return stopped ? undefined : restorePublishes(input.context, true, handOver)
    })
    return () => {
      stopped = true
    }
  },
)
