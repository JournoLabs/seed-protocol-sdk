import {
  easName,
  listRelationEasName,
  listRelationKeyIn,
  listRelationKeysByModel,
  modelEasNames,
  type ListRelationKeys,
  type ModelEasNames,
  type QueryModels,
} from '@seedprotocol/eas/lite'
import { generateETag } from './cache/etag.js'

export { listRelationEasName }
export type { QueryModels }

type Registered = ListRelationKeys & { names: Map<string, ModelEasNames>; fingerprint: string }

let registered: Registered | null = null

/**
 * Sets the models query names List relations by, replacing any set before; `null` clears them.
 * A List relation's EAS name keeps the singular key and the related model run together
 * (`co_author_identity_ids`, `featured_portfolio_clip_ids`), so without the schema the key can't be
 * told apart from the model name; with it, the key comes back as the schema has it (`coAuthors`,
 * `featured`). Lists of models not given here keep the parse (`cos`, `featureds`). A model's
 * `previousNames` make a listing by its name include the Seeds published under them (ADR 0043).
 */
export function setQueryModels(models: QueryModels | null): void {
  if (!models) {
    registered = null
    return
  }
  const keys = listRelationKeysByModel(models)
  const { byModel } = keys
  const names = modelEasNames(models)
  const renamed = [...names].filter(([, { earlier }]) => earlier.length > 0).sort()
  const entries = [...byModel].map(([model, lists]) => [model, [...lists].sort()] as const).sort()
  registered =
    byModel.size > 0 || renamed.length > 0
      ? {
          ...keys,
          names,
          fingerprint: generateETag(JSON.stringify(renamed.length > 0 ? [entries, renamed] : entries)).slice(1, 9),
        }
      : null
}

/**
 * The schema key (snake form) of a List relation's EAS name in `modelName` (a seed's schema name),
 * from the models set with {@link setQueryModels}. Without a model, a key every model agrees on.
 */
export function modelListRelationKey(listEasName: string, modelName: string | undefined): string | undefined {
  return listRelationKeyIn(registered, listEasName, modelName)
}

/** Identifies the models set, for cache keys: records assembled under other models differ. Empty when none. */
export function queryModelsFingerprint(): string {
  return registered?.fingerprint ?? ''
}

/**
 * The EAS names a listing by `name` reads: with models set, those of the model that has or had it,
 * else `name`'s own.
 */
export function listedModelNames(name: string): ModelEasNames {
  const own = easName(name)
  return registered?.names.get(own) ?? { current: own, earlier: [] }
}
