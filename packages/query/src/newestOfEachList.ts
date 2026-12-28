import { isRelationProperty, relationPropertyKey, withoutReplacedLists } from '@seedprotocol/eas/lite'
import { parseEasPropertyMetadata } from './parseEasPropertyMetadata.js'
import { modelListRelationKey } from './queryModels.js'
import type { AttestationLike } from './types.js'

/** The seed's schema name of a property attestation. */
type ModelNameOf = (property: AttestationLike) => string | undefined

/** The EAS name of a List relation's attestation; undefined for anything else. */
function listEasName(property: AttestationLike): string | undefined {
  const parsed = parseEasPropertyMetadata(property.decodedDataJson)
  if (!parsed.ok) return undefined
  const { name, type, value } = parsed.metadata
  return name && Array.isArray(value) && isRelationProperty(name, type) ? name : undefined
}

/**
 * Canonical properties without the Lists that a newer attestation of the same Version replaced under
 * another name, as the models set with `setQueryModels` tell them: a List whose related model was
 * renamed is attested under two (ADR 0043).
 */
export function withoutRenamedLists(properties: AttestationLike[], modelNameOf: ModelNameOf): AttestationLike[] {
  return withoutReplacedLists(
    properties,
    (property) => {
      const name = listEasName(property)
      return name && modelListRelationKey(name, modelNameOf(property) || undefined)
    },
    (property) => property,
  )
}

/** The properties a record holds: of Lists that share a key, with or without models, the newest. */
export function newestOfEachList(properties: AttestationLike[], modelNameOf: ModelNameOf): AttestationLike[] {
  return withoutReplacedLists(
    properties,
    (property) => {
      const name = listEasName(property)
      return name && relationPropertyKey(name, true, modelListRelationKey(name, modelNameOf(property) || undefined))
    },
    (property) => property,
  )
}
