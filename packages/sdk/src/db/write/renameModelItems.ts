import { and, eq, inArray, isNull, ne, or, type SQL } from 'drizzle-orm'
import { easName, isPlaceholderUid, seedSchemaUid } from '@seedprotocol/eas'
import {
  metadata,
  models as modelsTable,
  pendingWrites,
  publishAttempts,
  publishProcesses,
  seeds,
  versions,
} from '@/seedSchema'
import { modelSchemas } from '@/seedSchema/ModelSchemaSchema'
import { writeInBatches } from '@/db/sqlParamBatches'
import { OPEN_STATUSES } from '@/db/write/publishAttempts'
import type { DefinitionsDb } from '@/db/write/definitions'
import type { CreateItemOp } from '@/outbox/itemAppliers'

/** Items of `model` stored under the name `from` move to the name `to`. */
export type ModelItemsMove = {
  model: { id: number; schemaFileId: string | null }
  from: string
  to: string
}

type ItemRow = { localId: string | null; uid: string | null; schemaUid: string | null; type: string | null }

const itemColumns = { localId: seeds.localId, uid: seeds.uid, schemaUid: seeds.schemaUid, type: seeds.type }

/** Seeds with a publish running, or sent and not settled: their attestations use the old name. */
async function seedsBeingPublished(db: DefinitionsDb): Promise<Set<string>> {
  const attempts: { seedLocalIds: string }[] = await db
    .select({ seedLocalIds: publishAttempts.seedLocalIds })
    .from(publishAttempts)
    .where(inArray(publishAttempts.status, OPEN_STATUSES))
  const runs: { seedLocalId: string }[] = await db
    .select({ seedLocalId: publishProcesses.seedLocalId })
    .from(publishProcesses)
    .where(eq(publishProcesses.status, 'in_progress'))
  return new Set([
    ...attempts.flatMap((row) => JSON.parse(row.seedLocalIds) as string[]),
    ...runs.map((row) => row.seedLocalId),
  ])
}

/**
 * Gives items the type of the name their model has now, on the seed, its versions and its metadata.
 * Lists filter on that type, so it follows the model (ADR 0043). The EAS schema a Seed is under
 * can't change: a published item, or one being published, keeps `schema_uid`, computed from the
 * name it had when the row has none. A draft drops it, so its publish looks up the new name's.
 */
async function setItemsType(
  db: DefinitionsDb,
  items: ItemRow[],
  type: string,
  publishing: ReadonlySet<string>,
): Promise<void> {
  const drafts: string[] = []
  const published: string[] = []
  const withoutSchemaUid = new Map<string, string[]>()
  for (const { localId, uid, schemaUid, type: oldType } of items) {
    if (!localId) continue
    if (isPlaceholderUid(uid) && !publishing.has(localId)) {
      drafts.push(localId)
      continue
    }
    published.push(localId)
    if (!schemaUid && oldType) withoutSchemaUid.set(oldType, [...(withoutSchemaUid.get(oldType) ?? []), localId])
  }
  for (const [oldType, localIds] of withoutSchemaUid) {
    const schemaUid = seedSchemaUid(`bytes32 ${oldType}`)
    await writeInBatches(localIds, (ids) => db.update(seeds).set({ schemaUid }).where(inArray(seeds.localId, ids)))
  }
  await writeInBatches(drafts, (ids) => db.update(seeds).set({ schemaUid: null }).where(inArray(seeds.localId, ids)))
  await writeInBatches([...drafts, ...published], async (ids) => {
    await db.update(seeds).set({ type }).where(inArray(seeds.localId, ids))
    await db.update(versions).set({ seedType: type }).where(inArray(versions.seedLocalId, ids))
    await db.update(metadata).set({ modelType: type }).where(inArray(metadata.seedLocalId, ids))
  })
}

/** Moves every item stored under `oldType` to `type` ({@link setItemsType}). */
export async function moveItemsOfType(db: DefinitionsDb, oldType: string, type: string): Promise<void> {
  const items: ItemRow[] = await db.select(itemColumns).from(seeds).where(eq(seeds.type, oldType))
  await setItemsType(db, items, type, await seedsBeingPublished(db))
}

/**
 * Moves models' items to their new names, in the transaction that writes the models rows and before
 * it does: which items are whose is read from the names the rows still have, for all moves before
 * the first is written, so two models can swap names.
 *
 * An item belongs to the model whose id it has. One without a model id (synced from EAS) belongs to
 * it by type, unless another schema's model has that name too.
 */
export async function moveItemsToRenamedModels(db: DefinitionsDb, renames: ModelItemsMove[]): Promise<void> {
  const moves = renames
    .map((move) => ({ ...move, oldType: easName(move.from), newType: easName(move.to) }))
    .filter(({ oldType, newType }) => oldType !== newType)
  if (moves.length === 0) return

  const linked: { id: number; name: string }[] = await db
    .selectDistinct({ id: modelsTable.id, name: modelsTable.name })
    .from(modelsTable)
    .innerJoin(modelSchemas, eq(modelSchemas.modelId, modelsTable.id))
  const isShared = ({ model, oldType }: (typeof moves)[number]) =>
    linked.some((other) => other.id !== model.id && easName(other.name) === oldType)

  const owned: { items: ItemRow[]; newType: string }[] = []
  for (const move of moves) {
    const owners: SQL[] = []
    if (move.model.schemaFileId) owners.push(eq(seeds.modelFileId, move.model.schemaFileId))
    if (!isShared(move)) owners.push(and(isNull(seeds.modelFileId), eq(seeds.type, move.oldType))!)
    if (owners.length === 0) continue
    owned.push({
      newType: move.newType,
      items: await db.select(itemColumns).from(seeds).where(and(or(...owners), or(isNull(seeds.type), ne(seeds.type, move.newType)))),
    })
  }
  const publishing = await seedsBeingPublished(db)
  for (const { items, newType } of owned) await setItemsType(db, items, newType, publishing)

  // Item.create ops not applied yet: their seed rows don't exist to be moved
  const creates: { opId: string; value: string | null }[] = await db
    .select({ opId: pendingWrites.opId, value: pendingWrites.value })
    .from(pendingWrites)
    .where(and(eq(pendingWrites.kind, 'create'), eq(pendingWrites.status, 'pending')))
  for (const { opId, value } of creates) {
    const op = value ? (JSON.parse(value) as CreateItemOp) : undefined
    if (!op) continue
    const move = moves.find((candidate) =>
      op.seed.modelFileId
        ? op.seed.modelFileId === candidate.model.schemaFileId
        : op.seed.type === candidate.oldType && !isShared(candidate),
    )
    if (!move) continue
    const moved: CreateItemOp = {
      ...op,
      modelName: move.to,
      seed: { ...op.seed, type: move.newType, fields: { ...op.seed.fields, schemaUid: null } },
    }
    await db.update(pendingWrites).set({ value: JSON.stringify(moved) }).where(eq(pendingWrites.opId, opId))
  }
}
