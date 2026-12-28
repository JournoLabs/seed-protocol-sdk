/**
 * Lets the writers of models rows tell cached instances that a model was renamed, without importing
 * their classes (helpers/db -> Model is a circular import). Each class registers when it loads;
 * until then nothing of it is cached.
 */
import { and, inArray, isNotNull } from 'drizzle-orm'
import { BaseDb } from '@/db/Db/BaseDb'
import { clearNameMatchLevels } from '@/db/read/nameMatchLevels'
import { refreshCachedProperties } from '@/helpers/cachedPropertyRefresh'
import { models as modelsTable, properties, seeds } from '@/seedSchema'
import { chunkValues } from '@/db/sqlParamBatches'
import { easName } from '@seedprotocol/eas'

export type ModelRename = {
  /** The models row id. */
  modelId: number
  /** Model.id. */
  modelFileId: string
  from: string
  to: string
  /** File ids of the model's own properties. */
  propertyFileIds: ReadonlySet<string>
  /** File ids of the Relation and List properties that point at the model. */
  refPropertyFileIds: ReadonlySet<string>
}

type ModelRenameFollower = (renames: ModelRename[]) => void | Promise<void>

const followers = new Set<ModelRenameFollower>()

export function addModelRenameFollower(follower: ModelRenameFollower): void {
  followers.add(follower)
}

const readNames = async (modelFileIds: string[]): Promise<Map<string, { id: number; name: string }>> => {
  const rows: { id: number; name: string; modelFileId: string }[] = await BaseDb.getAppDb()!
    .select({ id: modelsTable.id, name: modelsTable.name, modelFileId: modelsTable.schemaFileId })
    .from(modelsTable)
    .where(inArray(modelsTable.schemaFileId, modelFileIds))
  return new Map(rows.map(({ modelFileId, ...row }) => [modelFileId, row]))
}

/**
 * Runs `write`, which can rename these models and commits before it resolves, then gives loaded
 * instances the names their rows have.
 */
export async function withModelRenamesFollowed<T>(modelFileIds: string[], write: () => Promise<T>): Promise<T> {
  if (modelFileIds.length === 0) return write()
  const before = await readNames(modelFileIds)
  const result = await write()
  const after = await readNames(modelFileIds)
  const renamed = [...after].flatMap(([modelFileId, { id, name }]) => {
    const from = before.get(modelFileId)?.name
    return from !== undefined && from !== name ? [{ modelFileId, modelId: id, from, to: name }] : []
  })
  if (renamed.length === 0) return result

  // A read during the transaction may have cached the names from before it
  clearNameMatchLevels()
  const db = BaseDb.getAppDb()!
  const ids = renamed.map(({ modelId }) => modelId)
  const own: { modelId: number; fileId: string }[] = await db
    .select({ modelId: properties.modelId, fileId: properties.schemaFileId })
    .from(properties)
    .where(and(inArray(properties.modelId, ids), isNotNull(properties.schemaFileId)))
  const refs: typeof own = await db
    .select({ modelId: properties.refModelId, fileId: properties.schemaFileId })
    .from(properties)
    .where(and(inArray(properties.refModelId, ids), isNotNull(properties.schemaFileId)))
  const fileIdsOf = (rows: typeof own, modelId: number) =>
    new Set(rows.filter((row) => row.modelId === modelId).map((row) => row.fileId))
  const renames = renamed.map((rename) => ({
    ...rename,
    propertyFileIds: fileIdsOf(own, rename.modelId),
    refPropertyFileIds: fileIdsOf(refs, rename.modelId),
  }))
  for (const follower of followers) await follower(renames)
  await refreshCachedProperties([...new Set(refs.map((row) => row.fileId))])
  return result
}

/** An item, or a property of one, as its cached instance knows it. */
type CachedItemContext = { modelFileId?: string | null; modelName?: string; seedLocalId?: string | null }

/**
 * The new model name for each cached instance whose item followed a rename: by model id, else (an
 * item synced from EAS has none) by the type its row has now.
 */
export async function renamedCachedItems<T>(
  renames: ModelRename[],
  instances: T[],
  contextOf: (instance: T) => CachedItemContext,
): Promise<Array<{ instance: T; modelName: string }>> {
  const followed: Array<{ instance: T; modelName: string }> = []
  const byType: Array<{ instance: T; seedLocalId: string; rename: ModelRename }> = []
  for (const instance of instances) {
    const { modelFileId, modelName, seedLocalId } = contextOf(instance)
    const rename = renames.find((candidate) =>
      modelFileId ? candidate.modelFileId === modelFileId : candidate.from === modelName,
    )
    if (!rename) continue
    if (modelFileId) followed.push({ instance, modelName: rename.to })
    else if (seedLocalId) byType.push({ instance, seedLocalId, rename })
  }
  if (byType.length === 0) return followed
  const typeOf = new Map<string, string | null>()
  for (const ids of chunkValues([...new Set(byType.map(({ seedLocalId }) => seedLocalId))])) {
    const rows: { localId: string; type: string | null }[] = await BaseDb.getAppDb()!
      .select({ localId: seeds.localId, type: seeds.type })
      .from(seeds)
      .where(inArray(seeds.localId, ids))
    for (const { localId, type } of rows) typeOf.set(localId, type)
  }
  for (const { instance, seedLocalId, rename } of byType) {
    if (typeOf.get(seedLocalId) === easName(rename.to)) followed.push({ instance, modelName: rename.to })
  }
  return followed
}
