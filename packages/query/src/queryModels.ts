import {
  listRelationEasName,
  listRelationKeyIn,
  listRelationKeysByModel,
  type ListRelationKeys,
  type QueryModels,
} from '@seedprotocol/eas/lite'
import { generateETag } from './cache/etag.js'

export { listRelationEasName }
export type { QueryModels }

type Registered = ListRelationKeys & { fingerprint: string }

let registered: Registered | null = null

/**
 * Sets the models query names List relations by, replacing any set before; `null` clears them.
 * A List relation's EAS name keeps the singular key and the related model run together
 * (`co_author_identity_ids`, `featured_portfolio_clip_ids`), so without the schema the key can't be
 * told apart from the model name; with it, the key comes back as the schema has it (`coAuthors`,
 * `featured`). Lists of models not given here keep the parse (`cos`, `featureds`).
 */
export function setQueryModels(models: QueryModels | null): void {
  if (!models) {
    registered = null
    return
  }
  const keys = listRelationKeysByModel(models)
  const { byModel } = keys
  const entries = [...byModel].map(([model, lists]) => [model, [...lists].sort()] as const).sort()
  registered = byModel.size > 0 ? { ...keys, fingerprint: generateETag(JSON.stringify(entries)).slice(1, 9) } : null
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
