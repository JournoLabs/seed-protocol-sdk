import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from '@seedprotocol/react'
import { BaseDb, publishProcesses } from '@seedprotocol/sdk'
import { eq, desc } from 'drizzle-orm'
import { usePublishProcess } from './usePublishProcess'
import { useArweaveL1Finalize } from './useArweaveL1Finalize'
import { describePublishRun, getPublishMachineValueForUi } from '~/helpers/publishDisplayHelpers'
import {
  onPublishLockHolderChange,
  publishLockHolder,
  type PublishLockHolder,
} from '~/services/publishManager/publishLocks'

export type PublishProcessStatus = 'in_progress' | 'completed' | 'failed' | 'interrupted'

export interface PublishProcessRecord {
  id: number
  seedLocalId: string
  modelName: string
  schemaId?: string
  status: PublishProcessStatus
  startedAt: number
  completedAt?: number
  errorMessage?: string
  errorStep?: string
  errorDetails?: string
  /** Stable error code (e.g. `ManagedAccountPublishError.code`) when the failure had one. */
  errorCode?: string
  /**
   * For a `PublishServiceUnreachableError`: JSON `{ url, userOpSent? }`, the URL that gave no
   * response and whether the bundler had taken the UserOp.
   */
  errorService?: string
  /**
   * Bytes the publish uploaded: the sum of its data items as sent. `0` when it had nothing to
   * upload. Null until its uploads are done, and when a size isn't known.
   */
  uploadedBytes?: number | null
  persistedSnapshot: string
  createdAt?: number
  updatedAt?: number
}

/**
 * A seed's publish: the live run (if any), its latest `publish_processes` row and its Arweave L1
 * finalization jobs.
 *
 * `isActive` is true while a run is in flight: a publish actor is registered for the seed, or the
 * latest row is `in_progress`, and the run's value is not terminal (`success`, `failure`,
 * `stopping`). A run that ends is not active while its final save is still being written. A run
 * parked on a recoverable error (`describePublishRun(publishValue).awaitingRetry`) stays active:
 * it still holds the item and continues on `PublishManager.retryAttestations`.
 *
 * `heldBy` says which tab holds the seed's publish lock (`publishLockHolder`): `'here'`,
 * `'other-tab'` or `'none'`, and `undefined` until it is first read. When another tab holds it and
 * the row is `in_progress`, `publishValue` is the state that tab last saved, so a publish parked in
 * another tab reads `awaitingRetry` here too; it is retried in that tab. `heldBy` is read again when
 * the row or this tab's run changes, and on `onPublishLockHolderChange` for the seed: when a tab
 * takes the lock, including this one taking over from a tab that closed.
 *
 * `partsSent` and `expectedParts` follow a split publish on the `multiPublish` route (ADR 0036): how
 * many parts are recorded on chain and how many the publish is expected to take. A host waiting for
 * a publish can extend its wait while `partsSent` rises. They come from this tab's run, else from the
 * state the row last saved while it is `in_progress`, and are `undefined` before `checking` sets
 * them, on direct EAS, and with no run or saved state.
 */
type PartsProgress = { partsSent?: number; expectedParts?: number }

function partsProgressOf(context: PartsProgress | undefined): PartsProgress {
  return { partsSent: context?.partsSent, expectedParts: context?.expectedParts }
}

/** The parts progress a saved run's snapshot holds. */
function savedPartsProgress(persistedSnapshot: string | undefined): PartsProgress {
  if (!persistedSnapshot) return {}
  try {
    return partsProgressOf((JSON.parse(persistedSnapshot) as { context?: PartsProgress }).context)
  } catch {
    return {}
  }
}

/** The run's parts progress, re-read on each of its snapshots. */
function useRunPartsProgress(publishProcess: import('xstate').ActorRef<any, any> | null | undefined): PartsProgress | undefined {
  const [progress, setProgress] = useState<PartsProgress | undefined>(undefined)
  useEffect(() => {
    if (!publishProcess) {
      setProgress(undefined)
      return
    }
    const read = (snapshot: { context?: PartsProgress }) => {
      const next = partsProgressOf(snapshot?.context)
      setProgress((prev) =>
        prev && prev.partsSent === next.partsSent && prev.expectedParts === next.expectedParts ? prev : next,
      )
    }
    read(publishProcess.getSnapshot())
    const sub = publishProcess.subscribe(read)
    return () => sub.unsubscribe()
  }, [publishProcess])
  return progress
}

export function useItemPublishStatus(seedLocalId: string | undefined) {
  const { publishProcess, value } = usePublishProcess(seedLocalId ?? '')
  const runProgress = useRunPartsProgress(publishProcess)
  const arweaveL1 = useArweaveL1Finalize(seedLocalId)

  const db = BaseDb.getAppDb()
  const latestProcessRowQuery = useMemo(
    () =>
      seedLocalId && db
        ? db
            .select()
            .from(publishProcesses)
            .where(eq(publishProcesses.seedLocalId, seedLocalId))
            .orderBy(desc(publishProcesses.startedAt))
            .limit(1)
        : null,
    [db, seedLocalId]
  )
  const latestRecords = useLiveQuery(latestProcessRowQuery)

  const record = latestRecords?.[0] as PublishProcessRecord | undefined

  const [heldBy, setHeldBy] = useState<PublishLockHolder | undefined>(undefined)
  const recordStatus = record?.status
  const recordUpdatedAt = record?.updatedAt
  // A new seed starts unknown; a row change keeps the last answer until the new one arrives.
  useEffect(() => setHeldBy(undefined), [seedLocalId])
  const [lockChanges, setLockChanges] = useState(0)
  useEffect(() => {
    if (!seedLocalId) return
    return onPublishLockHolderChange((changed) => {
      if (changed === seedLocalId) setLockChanges((n) => n + 1)
    })
  }, [seedLocalId])
  useEffect(() => {
    if (!seedLocalId) return
    let current = true
    publishLockHolder(seedLocalId).then(
      (holder) => {
        if (current) setHeldBy(holder)
      },
      () => {},
    )
    return () => {
      current = false
    }
  }, [seedLocalId, publishProcess, recordStatus, recordUpdatedAt, lockChanges])

  const publishValue =
    value ?? (heldBy === 'other-tab' && record?.status === 'in_progress' ? getPublishMachineValueForUi(record) : undefined)

  const savedSnapshot = !publishProcess && record?.status === 'in_progress' ? record.persistedSnapshot : undefined
  const { partsSent, expectedParts } = useMemo(
    () => (publishProcess ? (runProgress ?? {}) : savedPartsProgress(savedSnapshot)),
    [publishProcess, runProgress, savedSnapshot],
  )

  const isActive =
    !describePublishRun(value).terminal && (!!publishProcess || record?.status === 'in_progress')

  return {
    latestRecord: record,
    publishProcess,
    isActive,
    publishValue,
    heldBy,
    partsSent,
    expectedParts,
    arweaveL1Pending: arweaveL1.hasPendingL1,
    arweaveL1Jobs: arweaveL1.jobs,
    arweaveL1Summary: arweaveL1,
  }
}
