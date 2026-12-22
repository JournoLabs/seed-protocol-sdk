import { createActor, type EventObject } from 'xstate'
import { publishMachine } from '../../publish'
import { subscribe } from './subscribe'
import { releasePublishLock } from '../publishLocks'
import { markInProgressPublishInterrupted } from './savePublish'
import { isRestorableSnapshot, parkInterruptedAttestation, type PersistedSnapshot } from './restorableSnapshot'
import { noteRestoredRunId } from './restoredRunIds'
import { stopWaitingForWallet, waitForWallet, walletPublishesAs } from '../walletWait'

// Kept apart from restoreFromDb so tests that replace that actor still restore runs (takeover.ts).

/**
 * XState `persistContext` serializes actor refs as `{ xstate$$type: 1, id }`. `restoreSnapshot` swaps those
 * for live child actors; if the id is not in `snapshot.children`, `context.item` becomes `undefined` and
 * restored publishes throw on resume (e.g. createAttestations). Real item data is always a plain object.
 */
function isPersistedActorRef(value: unknown): value is { xstate$$type: number; id: string } {
  return (
    value !== null &&
    typeof value === 'object' &&
    'xstate$$type' in value &&
    (value as { xstate$$type: number }).xstate$$type === 1 &&
    typeof (value as { id?: unknown }).id === 'string'
  )
}

function patchPublishContextItemForRestore(
  parsed: PersistedSnapshot,
  seedLocalId: string,
  record: { modelName?: string | null; schemaId?: string | null },
) {
  parsed.context = parsed.context ?? {}
  const raw = parsed.context.item
  if (isPersistedActorRef(raw)) {
    parsed.context.item = {
      seedLocalId,
      modelName: parsed.context.modelName ?? record.modelName ?? '',
      schemaId: parsed.context.schemaId ?? record.schemaId ?? undefined,
    }
    return
  }
  parsed.context.item = {
    ...(typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}),
    seedLocalId,
    modelName:
      (raw as { modelName?: string } | undefined)?.modelName ??
      parsed.context.modelName ??
      record.modelName ??
      '',
    schemaId:
      (raw as { schemaId?: string } | undefined)?.schemaId ??
      parsed.context.schemaId ??
      record.schemaId ??
      undefined,
  }
}

/** A `publish_processes` row as restore reads it. */
type PublishRowForRestore = {
  seedLocalId: string
  persistedSnapshot: string
  modelName?: string | null
  schemaId?: string | null
}

type ReadPublishRow = { parsed: PersistedSnapshot; seedLocalId: string }

/** The row's saved run, `undefined` when it finished, or `'unreadable'` when it doesn't parse. */
export function readPublishRow(record: PublishRowForRestore): ReadPublishRow | undefined | 'unreadable' {
  let parsed: PersistedSnapshot
  try {
    parsed = JSON.parse(record.persistedSnapshot) as PersistedSnapshot
  } catch {
    return 'unreadable'
  }
  if (parsed.status === 'done') return undefined
  const seedLocalId = parsed.context?.item?.seedLocalId ?? record.seedLocalId
  if (!seedLocalId) return undefined
  return { parsed, seedLocalId }
}

export type RestoredRun = {
  publishProcess: import('xstate').ActorRef<any, any>
  subscription: import('xstate').ActorRef<any, EventObject>
}

/**
 * Starts the saved run of a seed whose publish lock this tab holds, and passes it to `handOver` with
 * no await in between, so a stop never finds it running and unknown to the manager. Resolves whether
 * it started. A run that can't resume is marked interrupted, so it doesn't stay in progress and can
 * be published again, and its lock is let go; that gives `false`. So does a run this tab's publish wallet doesn't publish as
 * (walletWait.ts): its row stays in progress, its lock is let go, and the tab checks it again when
 * its wallet changes.
 */
export async function startRestoredRun(
  { parsed, seedLocalId }: ReadPublishRow,
  record: PublishRowForRestore,
  handOver: (run: RestoredRun) => void,
): Promise<boolean> {
  if (!isRestorableSnapshot(parsed)) {
    await markInProgressPublishInterrupted(seedLocalId).catch(() => {})
    releasePublishLock(seedLocalId)
    return false
  }
  // Noted before the lock goes: a listener told of the release may switch the wallet at once.
  if (!walletPublishesAs(parsed.context?.address)) {
    waitForWallet(seedLocalId, parsed.context?.address)
    releasePublishLock(seedLocalId)
    return false
  }
  stopWaitingForWallet(seedLocalId)

  // Item is an SDK class instance; persistence loses getters. Also strip mistaken XState actor stubs on item.
  patchPublishContextItemForRestore(parsed, seedLocalId, record)
  // An invoked actor restarts from the input it was saved with, so its item needs the same patch:
  // a run saved while preparing its uploads reads them for that item.
  for (const child of Object.values(parsed.children ?? {})) {
    const input = (child as { snapshot?: { input?: { context?: Record<string, unknown> } } } | null)?.snapshot?.input
    if (input?.context) input.context.item = parsed.context!.item
  }
  const reconcile = parkInterruptedAttestation(parsed)

  const publishProcess = createActor(publishMachine as unknown as import('xstate').AnyActorLogic, {
    snapshot: parsed as any,
    input: undefined,
  })
  const subscription = createActor(subscribe, { input: { publishProcess, seedLocalId } })

  const publishRunId = (parsed.context as { publishRunId?: unknown } | undefined)?.publishRunId
  if (typeof publishRunId === 'string') noteRestoredRunId(publishRunId)
  publishProcess.start()
  subscription.start()
  if (reconcile) publishProcess.send({ type: 'retry' })
  handOver({ publishProcess, subscription })
  return true
}

