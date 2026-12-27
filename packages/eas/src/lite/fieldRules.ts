/**
 * How an attested property becomes a record field: which properties are relations, the key each
 * one is returned under, how its value reads, and when two values are the same.
 */
import pluralize from 'pluralize'
import { decodeEasNumber, isEasEmptyValue, isNumericEasType, isUnfilledReference } from '../easValues.js'

/** Matches SDK list storage: singular(schemaKey) + PascalCase(ref) + "Ids", e.g. authorIdentityIds → authors */
const CAMEL_LIST_RELATION_IDS = /^(.+?)([A-Z][a-zA-Z]+)Ids$/

/**
 * Maps list-relation storage / wire names to schema-facing plural keys (e.g. `authorIdentityIds` → `authors`).
 * Non-matching keys are returned unchanged.
 */
export function publicListRelationPropertyKey(propertyKey: string): string {
  const camel = CAMEL_LIST_RELATION_IDS.exec(propertyKey)
  if (camel) {
    const singularPart = camel[1]
    if (singularPart) return pluralize(singularPart)
  }
  if (propertyKey.endsWith('_ids')) {
    const base = propertyKey.slice(0, -4)
    const segments = base.split('_').filter(Boolean)
    if (segments.length >= 2) {
      const singularProperty = segments[0]!
      return singularProperty.endsWith('s') ? singularProperty : pluralize(singularProperty)
    }
    return pluralize(base)
  }
  return propertyKey
}

/**
 * Whether a property attestation is a relation (its value a related seed's UID). The SDK writes
 * Relation and List properties as `bytes32` / `bytes32[]`, so the type decides; a `string external_id`
 * is not a relation. The `_id` / `_ids` name suffix decides only when the attestation has no type.
 */
export function isRelationProperty(easName: string, easType: string | undefined): boolean {
  if (easName === 'storage_transaction_id' || easName === 'storage_provider_transaction_id') {
    return false
  }
  if (easType) return easType === 'bytes32' || easType === 'bytes32[]'
  return easName.endsWith('_id') || easName.endsWith('_ids')
}

/**
 * The key a relation property is returned under, from its EAS name: a list's schema key
 * (`author_identity_ids` → `authors`), a single relation's name without `_id` (`author_id` →
 * `author`). A list's EAS name is `singular(key) + Model + Ids`, which keeps neither where the key
 * ends and the model starts nor whether the key was plural. A list takes `modelListKey`, the
 * schema key in snake form (see `listRelationKeyIn`), when given (`co_author_identity_ids` →
 * `co_authors`); otherwise the first word, plural (`cos`, `featureds`).
 */
export function relationPropertyKey(easName: string, isList: boolean, modelListKey?: string): string {
  if (isList) return modelListKey ?? publicListRelationPropertyKey(easName)
  return easName.endsWith('_id') ? easName.slice(0, -3) : easName
}

/** `published_at` → `publishedAt`. */
export const toCamelCase = (name: string): string =>
  name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())

/** A property attestation's value as attested, read by its EAS name and type. */
export type AttestedField = {
  /**
   * A decimal string for integer types (ADR 0010), a boolean for `bool`, a string array for array
   * types, otherwise the attested string.
   */
  value: string | boolean | readonly string[]
  /** Whether the value names other seeds by uid. */
  isRelation: boolean
  isList: boolean
}

function valueOf(easType: string | undefined, raw: unknown): AttestedField['value'] | undefined {
  if (Array.isArray(raw)) {
    const itemType = easType?.replace(/\[\]$/, '')
    return raw.map((v) => (isNumericEasType(itemType) ? decodeEasNumber(v) : undefined) ?? String(v))
  }
  if (easType === 'bool') return raw === true || raw === 'true'
  if (isNumericEasType(easType)) return decodeEasNumber(raw)
  if (typeof raw === 'string') return raw
  return raw === undefined || raw === null ? undefined : JSON.stringify(raw)
}

/**
 * The attested value of a property, from the indexer's `decodedDataJson` or from `decodeEasData`.
 * Null when there is none: a removed value (ADR 0021), a single reference the publish contract
 * never filled, or a value that can't be read. Unfilled entries are left out of lists.
 */
export function attestedFieldValue(
  easName: string,
  easType: string | undefined,
  raw: unknown,
): AttestedField | null {
  if (isEasEmptyValue(easType, raw)) return null
  const isRelation = isRelationProperty(easName, easType)
  // An unfilled reference slot names no seed
  if (isRelation && isUnfilledReference(raw)) return null
  const isList = Array.isArray(raw)
  const value = valueOf(
    easType,
    isRelation && Array.isArray(raw) ? raw.filter((v) => !isUnfilledReference(v)) : raw,
  )
  return value === undefined ? null : { value, isRelation, isList }
}

/**
 * The keys a record holds a field under: the snake_case key (the relation key for a relation) and
 * its camelCase alias, when that differs. `modelListKey` as in {@link relationPropertyKey}.
 */
export function recordKeysOf(
  easName: string,
  field: Pick<AttestedField, 'isRelation' | 'isList'>,
  modelListKey?: string,
): { key: string; alias?: string } {
  const key = field.isRelation ? relationPropertyKey(easName, field.isList, modelListKey) : easName
  const alias = toCamelCase(key)
  return alias === key ? { key } : { key, alias }
}

/**
 * Stable-ish deep equality for changelog value comparison.
 */
export function changelogValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === undefined || b === undefined) return false
  if (a === null || b === null) return a === b
  if (typeof a !== typeof b) return false
  if (typeof a !== 'object') return false
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}
