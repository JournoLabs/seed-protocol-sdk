import { and, asc, eq, inArray } from 'drizzle-orm'
import { BaseDb } from '@/db/Db/BaseDb'
import { publishAttempts, type PublishAttemptType } from '@/seedSchema'

/**
 * `sending`: about to send, or sent with no hash yet. `sent`: the hash is known. `landed`: the
 * receipt arrived and recording hasn't finished. `recorded`, `notSent` and `reverted` end an attempt,
 * and so does `abandoned`: the host chose to send again without knowing what happened to this one.
 */
export type PublishAttemptStatus =
  | 'sending'
  | 'sent'
  | 'landed'
  | 'recorded'
  | 'notSent'
  | 'reverted'
  | 'abandoned'

export const OPEN_STATUSES: PublishAttemptStatus[] = ['sending', 'sent', 'landed']

export type NewPublishAttempt = Omit<
  PublishAttemptType,
  'seedLocalIds' | 'txHash' | 'attestationUids' | 'status' | 'createdAt' | 'updatedAt'
> & { seedLocalIds: string[] }

const overlaps = (row: PublishAttemptType, seeds: Set<string>): boolean =>
  (JSON.parse(row.seedLocalIds) as string[]).some((id) => seeds.has(id))

/**
 * The app database, or a "not ready" error naming `caller`. `BaseDb.getAppDb()` alone throws
 * "Db not configured" before a host has configured the SDK, which doesn't say what to wait for.
 */
export function readyAppDb(caller: string): NonNullable<ReturnType<typeof BaseDb.getAppDb>> {
  const db = BaseDb.isAppDbReady() ? BaseDb.getAppDb() : undefined
  if (!db) throw new Error(`${caller}: the database is not ready`)
  return db
}

/** Open attempts covering any of `seedLocalIds`. `claimPublishAttempt` lets one seed have one. */
export async function findOpenPublishAttempts(seedLocalIds: string[]): Promise<PublishAttemptType[]> {
  const db = readyAppDb('findOpenPublishAttempts')
  const open: PublishAttemptType[] = await db
    .select()
    .from(publishAttempts)
    .where(inArray(publishAttempts.status, OPEN_STATUSES))
  const seeds = new Set(seedLocalIds)
  return open.filter((row) => overlaps(row, seeds))
}

/**
 * How many `multiPublish` transactions the runs `publishRunIds` recorded: the parts of a split
 * publish already on chain (ADR 0036). Read from the rows rather than a run's saved state, which a
 * reload between parts can leave behind.
 */
export async function countRecordedPublishParts(publishRunIds: string[]): Promise<number> {
  if (publishRunIds.length === 0) return 0
  const db = readyAppDb('countRecordedPublishParts')
  const rows: Array<{ id: string }> = await db
    .select({ id: publishAttempts.id })
    .from(publishAttempts)
    .where(
      and(
        inArray(publishAttempts.publishRunId, publishRunIds),
        eq(publishAttempts.step, 'multiPublish'),
        eq(publishAttempts.status, 'recorded'),
      ),
    )
  return rows.length
}

/**
 * Attempts that sent under EntryPoint nonce key `nonceKey` (a decimal string), from any run and of
 * any status: with a host `nonceKey`, each part of a split publish sends under its own key, so the
 * rows under a key say what became of that part (ADR 0036).
 */
export async function findPublishAttemptsByNonceKey(nonceKey: string): Promise<PublishAttemptType[]> {
  const db = readyAppDb('findPublishAttemptsByNonceKey')
  return db
    .select()
    .from(publishAttempts)
    .where(eq(publishAttempts.nonceKey, nonceKey))
    .orderBy(asc(publishAttempts.createdAt))
}

/**
 * The multiPublish parts a run recorded, oldest first: each part's transaction and, when it was
 * recorded after attempt rows kept them, the uids it attested (`attestationUids`, a JSON array).
 */
export async function findRecordedPublishParts(publishRunId: string): Promise<PublishAttemptType[]> {
  const db = readyAppDb('findRecordedPublishParts')
  return db
    .select()
    .from(publishAttempts)
    .where(
      and(
        eq(publishAttempts.publishRunId, publishRunId),
        eq(publishAttempts.step, 'multiPublish'),
        eq(publishAttempts.status, 'recorded'),
      ),
    )
    .orderBy(asc(publishAttempts.createdAt))
}

/** Recorded attempts covering any of `seedLocalIds`, from any run, any step, oldest first. */
export async function findRecordedPublishAttempts(seedLocalIds: string[]): Promise<PublishAttemptType[]> {
  const db = readyAppDb('findRecordedPublishAttempts')
  const recorded: PublishAttemptType[] = await db
    .select()
    .from(publishAttempts)
    .where(eq(publishAttempts.status, 'recorded'))
    .orderBy(asc(publishAttempts.createdAt))
  const seeds = new Set(seedLocalIds)
  return recorded.filter((row) => overlaps(row, seeds))
}

/**
 * Commits an attempt row before a send, unless an open attempt covers any of its seeds: that one's
 * transaction may have landed, so sending could attest the same seeds twice. The check and the
 * insert are one database transaction.
 * @returns the open attempt in the way, or `undefined` once this one is committed
 * @throws when there is no database, because a send nothing recorded can't be recovered from
 */
export async function claimPublishAttempt(
  attempt: NewPublishAttempt,
): Promise<PublishAttemptType | undefined> {
  readyAppDb('claimPublishAttempt')
  return BaseDb.transaction(async (tx) => {
    const open: PublishAttemptType[] = await tx
      .select()
      .from(publishAttempts)
      .where(inArray(publishAttempts.status, OPEN_STATUSES))
    const seeds = new Set(attempt.seedLocalIds)
    const blockedBy = open.find((row) => overlaps(row, seeds))
    if (blockedBy) return blockedBy
    const now = Date.now()
    await tx.insert(publishAttempts).values({
      ...attempt,
      seedLocalIds: JSON.stringify(attempt.seedLocalIds),
      status: 'sending',
      createdAt: now,
      updatedAt: now,
    })
    return undefined
  })
}

/**
 * Moves an attempt on, in `db` when given (a transaction). `nonceKey: null` and `entryPoint: null`
 * record that the send went out under a key of the wallet's own, so reconcile doesn't read the
 * attempt's key.
 */
export async function updatePublishAttempt(
  id: string,
  update:
    | { status: PublishAttemptStatus; txHash?: string; attestationUids?: string[] }
    | { nonceKey: null; entryPoint: null },
  { db: given }: { db?: NonNullable<ReturnType<typeof BaseDb.getAppDb>> | null } = {},
): Promise<void> {
  const db = given === undefined ? readyAppDb('updatePublishAttempt') : given
  if (!db) throw new Error('updatePublishAttempt: the database is not ready')
  await db
    .update(publishAttempts)
    .set({
      ...update,
      ...('attestationUids' in update && update.attestationUids && { attestationUids: JSON.stringify(update.attestationUids) }),
      updatedAt: Date.now(),
    })
    .where(eq(publishAttempts.id, id))
}
