/** The schema keys of List relations, read from a schema file's models. */
import pluralize from 'pluralize'
import { easName } from '../easNames.js'
import { pickLatestPropertyAttestationsByRefAndSchema, type AttestationLikeForCanonical } from '../easPropertyCanonical.js'

// The index signature keeps this from being a weak type: a schema file's property, whose own
// fields are all optional, then passes without a cast.
type QueryModelProperty = {
  readonly [field: string]: unknown
  readonly name?: string
  readonly type?: string
  readonly dataType?: string
  readonly ref?: string
  readonly refModelName?: string
  readonly refValueType?: string
  readonly items?: { readonly model?: string }
}

type QueryModel = {
  readonly [field: string]: unknown
  readonly name?: string
  /** Names the model had before (ADR 0043): its earlier Seeds and List relations are under them. */
  readonly previousNames?: readonly string[]
  readonly properties: { readonly [propertyName: string]: QueryModelProperty } | readonly QueryModelProperty[]
}

/**
 * A schema file's `models`, as much of it as query reads: each List property's `ref` (or the older
 * `items.model`). A `SchemaFileFormat['models']` from `@seedprotocol/sdk` can be passed as it is.
 * Some tools write `models` and each model's `properties` as arrays with a `name` on each entry;
 * those are read the same way, and entries with no `name` are skipped.
 */
export type QueryModels = { readonly [modelName: string]: QueryModel } | readonly QueryModel[]

export type ListRelationKeys = {
  /** By the model's EAS name: a List relation's EAS name → its schema key's EAS name. */
  byModel: Map<string, Map<string, string>>
  /** Same, over every model, for EAS names that mean the same key in each model that has them. */
  anyModel: Map<string, string>
}

/** [name, entry] of a keyed object, or of an array's entries that have a `name`. */
function namedEntries<T extends { readonly name?: string }>(entries: { readonly [name: string]: T } | readonly T[]): [string, T][] {
  if (!Array.isArray(entries)) return Object.entries(entries as { readonly [name: string]: T })
  return (entries as readonly T[]).flatMap((entry) => (entry?.name ? [[entry.name, entry] as [string, T]] : []))
}

/**
 * The EAS name the SDK publishes a List relation under: `singular(key) + Ref + Ids`
 * (`coAuthors` of `Identity` → `co_author_identity_ids`), as `listRelationEasPropertyName` in the
 * SDK writes it.
 */
export function listRelationEasName(propertyName: string, ref: string): string {
  const storageName = propertyName.endsWith(`${ref}Ids`) ? propertyName : `${pluralize(propertyName, 1)}${ref}Ids`
  return easName(storageName)
}

/** A model's EAS names: the one new Seeds are attested under, and the ones earlier Seeds are. */
export type ModelEasNames = { readonly current: string; readonly earlier: readonly string[] }

/**
 * The EAS names of each model, by every one of them. A name some model has now is that model's, and
 * no other's earlier one; an earlier name two models give is neither's.
 */
export function modelEasNames(models: QueryModels): Map<string, ModelEasNames> {
  const entries = namedEntries(models)
  const currentNames = new Set(entries.map(([name]) => easName(name)))
  const owners = new Map<string, Set<string>>()
  for (const [name, model] of entries) {
    for (const previous of model?.previousNames ?? []) {
      const earlier = easName(previous)
      if (currentNames.has(earlier)) continue
      owners.set(earlier, (owners.get(earlier) ?? new Set()).add(easName(name)))
    }
  }
  const byName = new Map<string, ModelEasNames>()
  for (const current of currentNames) {
    const earlier = [...owners].filter(([, of]) => of.size === 1 && of.has(current)).map(([name]) => name)
    const names = { current, earlier }
    for (const name of [current, ...earlier]) byName.set(name, names)
  }
  return byName
}

/** The names a List's EAS name can end in: its ref model's, now and before. */
function refNames(entries: readonly [string, QueryModel][], ref: string): string[] {
  const target = entries.find(([name]) => name === ref)
  return [ref, ...(target?.[1]?.previousNames ?? [])]
}

/**
 * The List relation keys of `models`. A renamed model's are also under its earlier names, and a List
 * of a renamed model is also found by the names it published under before (ADR 0043).
 */
export function listRelationKeysByModel(models: QueryModels): ListRelationKeys {
  const byModel = new Map<string, Map<string, string>>()
  const keysByEasName = new Map<string, Set<string>>()
  const entries = namedEntries(models)
  const names = modelEasNames(models)
  for (const [modelName, model] of entries) {
    const lists = new Map<string, string>()
    const earlierLists: [listEasName: string, key: string][] = []
    for (const [propertyName, property] of namedEntries(model?.properties ?? {})) {
      if ((property.type ?? property.dataType)?.toLowerCase() !== 'list') continue
      const ref = property.ref ?? property.refModelName ?? property.items?.model
      if (!ref) continue
      const key = easName(propertyName)
      const [current, ...earlier] = refNames(entries, ref).map((name) => listRelationEasName(propertyName, name))
      lists.set(current!, key)
      for (const listEasName of earlier) earlierLists.push([listEasName, key])
    }
    // A name one of the model's Lists has now is that List's
    for (const [listEasName, key] of earlierLists) if (!lists.has(listEasName)) lists.set(listEasName, key)
    for (const [listEasName, key] of lists) {
      keysByEasName.set(listEasName, (keysByEasName.get(listEasName) ?? new Set()).add(key))
    }
    if (lists.size === 0) continue
    const current = easName(modelName)
    for (const name of [current, ...(names.get(current)?.earlier ?? [])]) byModel.set(name, lists)
  }
  const anyModel = new Map<string, string>()
  for (const [listEasName, keys] of keysByEasName) {
    if (keys.size === 1) anyModel.set(listEasName, [...keys][0]!)
  }
  return { byModel, anyModel }
}

/**
 * The schema key (snake form) of a List relation's EAS name in `modelName` (a seed's schema name).
 * Without a model, a key every model agrees on.
 */
export function listRelationKeyIn(
  keys: ListRelationKeys | null,
  listEasName: string,
  modelName?: string,
): string | undefined {
  if (!keys) return undefined
  const model = modelName !== undefined ? keys.byModel.get(easName(modelName)) : undefined
  return model?.get(listEasName) ?? keys.anyModel.get(listEasName)
}

/**
 * The current attestations of a Version without the Lists a newer one replaced under another name:
 * after a List's ref model is renamed, a Version can hold `author_author_ids` and
 * `author_writer_ids`, both the List `authors`, and the newest is its value (ADR 0043). `keyOf`
 * gives the schema key of a List (see {@link listRelationKeyIn}), and undefined for anything else.
 */
export function withoutReplacedLists<T>(
  rows: readonly T[],
  keyOf: (row: T) => string | undefined,
  attestationOf: (row: T) => AttestationLikeForCanonical,
): T[] {
  const lists = rows.flatMap((row) => {
    const key = keyOf(row)
    return key === undefined ? [] : [{ ...attestationOf(row), schemaId: key, row }]
  })
  if (lists.length < 2) return [...rows]
  const kept = new Set(pickLatestPropertyAttestationsByRefAndSchema(lists, { ifAllRevoked: 'newestRevoked' }).map(({ row }) => row))
  const replaced = new Set(lists.filter(({ row }) => !kept.has(row)).map(({ row }) => row))
  return rows.filter((row) => !replaced.has(row))
}
