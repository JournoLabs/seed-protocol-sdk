import { and, eq, inArray, isNull, or, type SQL } from 'drizzle-orm'
import { easName, isPlaceholderUid } from '@seedprotocol/eas'
import { metadata, modelUids, pendingWrites, publishAttempts, publishProcesses, seeds, versions } from '@/seedSchema'
import { writeInBatches } from '@/db/sqlParamBatches'
import { OPEN_STATUSES } from '@/db/write/publishAttempts'
import { ModelRenameError } from '@/Model/errors'
import type { DefinitionsDb } from '@/db/write/definitions'
import type { CreateItemOp } from '@/outbox/itemAppliers'

type RenamedModel = {
  /** The models row, with the name it has before the rename. */
  model: { id: number; name: string; schemaFileId: string | null }
  newName: string
  /** Another model has the old name too, so items with no model id may be that one's. */
  nameIsShared: boolean
  /**
   * Published items can't follow a rename: a Seed's EAS schema is fixed. `refuse` throws
   * ModelRenameError. `warn` leaves them under the old type, where the renamed model doesn't list
   * them: a schema file is applied during init, which must not fail.
   */
  onPublished: 'refuse' | 'warn'
}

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
 * Moves a model's drafts to the name it is about to get. Lists filter items on their type
 * (`seeds.type`, the model's EAS name), so a rename that leaves the type hides them. Drafts and the
 * model also drop the old name's EAS schema uid, so the next publish looks up the new one. Runs in
 * the transaction that renames the models row, before it does.
 */
export async function moveDraftsToRenamedModel(
  db: DefinitionsDb,
  { model, newName, nameIsShared, onPublished }: RenamedModel,
): Promise<void> {
  const oldType = easName(model.name)
  const newType = easName(newName)
  if (oldType === newType) return

  const owners: SQL[] = []
  if (model.schemaFileId) owners.push(eq(seeds.modelFileId, model.schemaFileId))
  if (!nameIsShared) owners.push(and(isNull(seeds.modelFileId), eq(seeds.type, oldType))!)
  if (owners.length > 0) {
    const items: { localId: string | null; uid: string | null }[] = await db
      .select({ localId: seeds.localId, uid: seeds.uid })
      .from(seeds)
      .where(or(...owners))
    const publishing = await seedsBeingPublished(db)
    const drafts = items.flatMap(({ localId, uid }) =>
      localId && isPlaceholderUid(uid) && !publishing.has(localId) ? [localId] : [],
    )
    const published = items.length - drafts.length
    if (published > 0) {
      if (onPublished === 'refuse') throw new ModelRenameError(model.name, newName, published)
      console.warn(
        `[seed] model "${model.name}" is renamed to "${newName}" by its schema file, but has ${published} published ` +
          `item${published === 1 ? '' : 's'}. They stay under "${model.name}" on EAS and "${newName}" doesn't list them. ` +
          `To keep them listed, keep "${model.name}" and add "${newName}" as a new model with its own id.`,
      )
    }

    await writeInBatches(drafts, async (ids) => {
      await db.update(seeds).set({ type: newType, schemaUid: null }).where(inArray(seeds.localId, ids))
      await db.update(versions).set({ seedType: newType }).where(inArray(versions.seedLocalId, ids))
      await db.update(metadata).set({ modelType: newType }).where(inArray(metadata.seedLocalId, ids))
    })
  }

  // Item.create ops not applied yet: their seed rows don't exist to be moved
  const creates: { opId: string; value: string | null }[] = await db
    .select({ opId: pendingWrites.opId, value: pendingWrites.value })
    .from(pendingWrites)
    .where(and(eq(pendingWrites.kind, 'create'), eq(pendingWrites.status, 'pending')))
  for (const { opId, value } of creates) {
    const op = value ? (JSON.parse(value) as CreateItemOp) : undefined
    if (!op) continue
    const ofModel = op.seed.modelFileId
      ? op.seed.modelFileId === model.schemaFileId
      : !nameIsShared && op.seed.type === oldType
    if (!ofModel) continue
    const moved: CreateItemOp = {
      ...op,
      modelName: newName,
      seed: { ...op.seed, type: newType, fields: { ...op.seed.fields, schemaUid: null } },
    }
    await db.update(pendingWrites).set({ value: JSON.stringify(moved) }).where(eq(pendingWrites.opId, opId))
  }

  await db.delete(modelUids).where(eq(modelUids.modelId, model.id))
}
