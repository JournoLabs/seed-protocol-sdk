import { decodeEasNumber, isEasEmptyValue, isNumericEasType, isUnfilledReference } from '@seedprotocol/eas'
import { parseEasPropertyMetadata } from './parseEasPropertyMetadata.js'
import { isRelationProperty, relationPropertyKey } from './listRelationKey.js'
import type {
  AttestationLike,
  ChangelogEntry,
  ChangelogOptions,
  PropertyChangelogEntry,
  VersionChangelogEntry,
} from './types.js'

const toCamelCase = (str: string): string => {
  return str.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())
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

export type DecodedProperty = {
  propertyName: string
  value: string | string[]
  camelName?: string
  /** The attestation records the property's removal (ADR 0021): readers treat it as absent. */
  removed?: boolean
}

/**
 * Decode a single property attestation into name + value (no relation expand).
 * Returns null when metadata cannot be parsed. `modelName` is the seed's schema name, which
 * names List relations when models are set (see `setQueryModels`).
 */
export function decodePropertyAttestation(
  property: AttestationLike,
  modelName?: string,
): DecodedProperty | null {
  const parsed = parseEasPropertyMetadata(property.decodedDataJson)
  if (!parsed.ok) return null

  const metadata = parsed.metadata
  let propertyNameSnake = metadata.name
  if (!propertyNameSnake) return null

  const easType = metadata.type
  let isRelation = false
  let isList = false
  if (isRelationProperty(propertyNameSnake, easType)) {
    isRelation = true
    isList = Array.isArray(metadata.value)
    propertyNameSnake = relationPropertyKey(propertyNameSnake, isList, modelName)
  }

  let propertyValue: string | string[] = metadata.value as string | string[]
  // An unfilled reference slot names no seed: absent, as in records
  if (isRelation && !isList && isUnfilledReference(propertyValue)) return null
  if (isRelation && isList && Array.isArray(propertyValue)) {
    propertyValue = propertyValue.map((v) => String(v)).filter((v) => !isUnfilledReference(v))
  } else if (typeof propertyValue !== 'string') {
    // ADR 0010: an integer value as its decimal string, not the indexer's `{ type: 'BigNumber', hex }`.
    const decimal = isNumericEasType(easType) ? decodeEasNumber(propertyValue) : undefined
    propertyValue = decimal ?? JSON.stringify(propertyValue)
  }

  const camelName = toCamelCase(propertyNameSnake)
  return {
    propertyName: propertyNameSnake,
    value: propertyValue,
    camelName: camelName !== propertyNameSnake ? camelName : undefined,
    ...(isEasEmptyValue(easType, metadata.value) && { removed: true }),
  }
}

/**
 * Build a flat property map from canonical property attestations for one Version, plus the keys that
 * are only camelCase aliases of a snake_case property. A property a real attestation names keeps its
 * own value even when another property's alias has the same key.
 */
export function flattenPropertyAttestations(
  properties: AttestationLike[],
  modelName?: string,
): { data: Record<string, unknown>; aliases: string[] } {
  const data: Record<string, unknown> = {}
  const decodedAll: DecodedProperty[] = []
  for (const property of properties) {
    const decoded = decodePropertyAttestation(property, modelName)
    // A removed property is absent, so it diffs as removed
    if (!decoded || decoded.removed) continue
    decodedAll.push(decoded)
    data[decoded.propertyName] = decoded.value
  }
  const real = new Set(decodedAll.map((d) => d.propertyName))
  const aliases = new Set<string>()
  for (const decoded of decodedAll) {
    if (decoded.camelName && !real.has(decoded.camelName)) {
      data[decoded.camelName] = decoded.value
      aliases.add(decoded.camelName)
    }
  }
  return { data, aliases: [...aliases] }
}

/**
 * Build a flat property map from canonical property attestations for one Version. A snake_case
 * property also appears under its camelCase alias.
 */
export function buildFlatSnapshotFromProperties(
  properties: AttestationLike[],
  modelName?: string,
): Record<string, unknown> {
  return flattenPropertyAttestations(properties, modelName).data
}

export type VersionSnapshot = {
  versionUid: string
  at: number
  data: Record<string, unknown>
  /**
   * Keys of `data` that are camelCase aliases of a snake_case property, from
   * `flattenPropertyAttestations`. The diff skips them. When omitted, a key counts as an alias when
   * another key camelizes to it.
   */
  aliases?: string[]
}

function isCamelAliasOfAnotherKey(key: string, keys: Set<string>): boolean {
  for (const other of keys) {
    if (other !== key && toCamelCase(other) === key) return true
  }
  return false
}

/**
 * Diff consecutive version snapshots (ascending by `at`).
 * First version: `before = {}`, all keys in `after` are changed.
 */
export function diffVersionSnapshots(
  sortedSnapshots: VersionSnapshot[],
): VersionChangelogEntry[] {
  const entries: VersionChangelogEntry[] = []
  let before: Record<string, unknown> = {}
  let beforeAliases: string[] | undefined

  for (const snap of sortedSnapshots) {
    const after = snap.data
    const keySet = new Set([...Object.keys(before), ...Object.keys(after)])
    const afterAliases = snap.aliases
    const changedKeys: string[] = []
    for (const key of keySet) {
      // A snake_case property is also stored under its camelCase alias: report it once, as snake
      // Skipped only when it's an alias in every snapshot that holds it. Without a list, a key is an
      // alias when another key in the diff camelizes to it.
      const aliasIn = (data: Record<string, unknown>, list: string[] | undefined): boolean =>
        !(key in data) || (list ? list.includes(key) : isCamelAliasOfAnotherKey(key, keySet))
      if (aliasIn(before, beforeAliases) && aliasIn(after, afterAliases)) continue
      if (!changelogValuesEqual(before[key], after[key])) {
        changedKeys.push(key)
      }
    }
    changedKeys.sort()
    entries.push({
      type: 'version',
      at: snap.at,
      versionUid: snap.versionUid,
      before: { ...before },
      after: { ...after },
      changedKeys,
    })
    before = after
    beforeAliases = snap.aliases
  }

  return entries
}

/**
 * Per-attestation property diffs across all versions (ordered by timeCreated asc).
 */
export function diffPropertyAttestations(
  properties: AttestationLike[],
  modelName?: string,
): PropertyChangelogEntry[] {
  const sorted = [...properties].sort((a, b) => {
    if (a.timeCreated !== b.timeCreated) return a.timeCreated - b.timeCreated
    return a.id.localeCompare(b.id)
  })

  const previousByProperty = new Map<string, unknown>()
  const entries: PropertyChangelogEntry[] = []

  for (const property of sorted) {
    const decoded = decodePropertyAttestation(property, modelName)
    if (!decoded) continue

    const names = [decoded.propertyName]
    if (decoded.camelName) names.push(decoded.camelName)

    // Emit one entry per logical property (snake); camel is alias only.
    const previousValue = previousByProperty.has(decoded.propertyName)
      ? previousByProperty.get(decoded.propertyName)
      : undefined
    // A removal's next value is undefined
    const nextValue = decoded.removed ? undefined : decoded.value

    if (!changelogValuesEqual(previousValue, nextValue)) {
      entries.push({
        type: 'property',
        at: property.timeCreated,
        versionUid: property.refUID,
        property: decoded.propertyName,
        attestationUid: property.id,
        previousValue,
        nextValue,
      })
    }

    previousByProperty.set(decoded.propertyName, nextValue)
    if (decoded.camelName) {
      previousByProperty.set(decoded.camelName, nextValue)
    }
  }

  return entries
}

/**
 * Filter by `since` (inclusive), then keep the newest `limit` entries (newest-first).
 * Returned array is newest-first when limit is applied; otherwise chronological (asc).
 */
export function applyChangelogFilters(
  entries: ChangelogEntry[],
  options?: ChangelogOptions,
): ChangelogEntry[] {
  let filtered = entries
  if (typeof options?.since === 'number') {
    const since = options.since
    filtered = filtered.filter((e) => e.at >= since)
  }

  if (typeof options?.limit === 'number' && options.limit >= 0) {
    // Newest-first slice, then reverse back to chronological for callers.
    const newestFirst = [...filtered].sort((a, b) => {
      if (b.at !== a.at) return b.at - a.at
      return 0
    })
    filtered = newestFirst.slice(0, options.limit).reverse()
  }

  return filtered
}
