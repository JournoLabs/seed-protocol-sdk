/** Which attestation a record key holds, and whether the record's value is the attested one. */
import {
  changelogValuesEqual,
  decodeEasData,
  isRelationProperty,
  listRelationKeyIn,
  listRelationKeysByModel,
  parseEasSchema,
  type QueryModels,
  type RecordField,
  recordFieldValue,
  recordKeysOf,
  withoutReplacedLists,
} from '@seedprotocol/eas/lite'

import type { IndexerRow } from '../eas/indexer.js'
import type { VerifyCheck, VerifyItem } from '../types.js'
import { lower, worstStatus } from './attestations.js'

/** A property attestation, read as a record would hold it. */
export type Field = {
  row: IndexerRow
  name: string
  type: string
  isRelation: boolean
  isList: boolean
  /** Null when the record has no such key: a removed value or a reference never filled. */
  record: RecordField | null
  /** Why the data couldn't be decoded. */
  unreadable?: string
}

/** Undefined when the schema isn't one that names a field. */
export function fieldOf(row: IndexerRow): Field | undefined {
  let name: string
  let type: string
  try {
    const [first] = parseEasSchema(row.schemaDefinition)
    if (!first) return undefined
    ;({ name, type } = first)
  } catch {
    return undefined
  }
  const isRelation = isRelationProperty(name, type)
  const field = { row, name, type, isRelation, isList: isRelation && type.endsWith('[]') }
  try {
    const [decoded] = decodeEasData(row.schemaDefinition, row.data)
    return { ...field, record: recordFieldValue(name, type, decoded?.value) }
  } catch (error) {
    return { ...field, record: null, unreadable: (error as Error).message }
  }
}

export const fieldsOf = (rows: readonly IndexerRow[]): Field[] =>
  rows.flatMap((row) => {
    const field = fieldOf(row)
    return field ? [field] : []
  })

/** Current ones first: live before revoked, then as `pickLatestPropertyAttestationsByRefAndSchema`. */
export function newestFirst(a: Field, b: Field): number {
  return (
    Number(a.row.revoked) - Number(b.row.revoked) ||
    b.row.timeCreated - a.row.timeCreated ||
    b.row.time - a.row.time ||
    lower(a.row.id).localeCompare(lower(b.row.id))
  )
}

/**
 * The one of several current attestations that a record holds under one key, as query assembles it:
 * revoked and removed values write nothing, and of the rest, read newest first with each write
 * replacing the last, the oldest stays.
 */
export function pickField(fields: readonly Field[]): Field | undefined {
  const live = fields.filter((field) => !field.row.revoked)
  const pool = live.length > 0 ? live : fields
  const valued = pool.filter((field) => field.record)
  return [...(valued.length > 0 ? valued : pool)].sort(
    (a, b) =>
      a.row.timeCreated - b.row.timeCreated ||
      a.row.time - b.row.time ||
      lower(a.row.id).localeCompare(lower(b.row.id)),
  )[0]
}

export type KeysOf = (field: Field) => {
  /** The keys query gives the field with these models. */
  keys: string[]
  /** The keys it gives a List relation without models. */
  fallback: string[]
  /** The schema key the models give a List relation. */
  listKey?: string
}

export function keysOfFields(models: QueryModels | undefined, schemaName: string): KeysOf {
  const listKeys = models ? listRelationKeysByModel(models) : null
  const names = ({ key, alias }: { key: string; alias?: string }): string[] => (alias ? [key, alias] : [key])
  return (field) => {
    const modelKey = field.isList ? listRelationKeyIn(listKeys, field.name, schemaName) : undefined
    return { keys: names(recordKeysOf(field.name, field, modelKey)), fallback: names(recordKeysOf(field.name, field)), listKey: modelKey }
  }
}

/**
 * `current` without the Lists a newer attestation replaced under another of their related model's
 * names, which query leaves out too (ADR 0043). Without models no two names are known to be one List.
 */
export const heldLists = (current: readonly Field[], keysOf: KeysOf): Field[] =>
  withoutReplacedLists(current, (field) => keysOf(field).listKey, ({ row }) => row)

export type KeyMatch = { kind: 'none' } | { kind: 'ambiguous' } | { kind: 'match'; field: Field }

/** The attestation among the current `fields` that a record holds under `key`. */
export function matchKey(key: string, fields: readonly Field[], keysOf: KeysOf): KeyMatch {
  let found = fields.filter((field) => keysOf(field).keys.includes(key))
  if (found.length === 0) found = fields.filter((field) => keysOf(field).fallback.includes(key))
  if (found.length === 0) return { kind: 'none' }
  // Two List relations can share a key; which one the record holds depends on the models.
  if (found.some((field) => field.isList) && new Set(found.map((field) => field.name)).size > 1) {
    return { kind: 'ambiguous' }
  }
  return { kind: 'match', field: pickField(found)! }
}

/** The attested fields among `current` that nothing in `named` accounts for, one item each. */
export function omittedFields(
  current: readonly Field[],
  named: ReadonlySet<string>,
  keysOf: KeysOf,
): { item: VerifyItem; field: Field }[] {
  const names = new Set(named)
  return current.flatMap((field) => {
    if (!field.record || field.row.revoked || names.has(field.name)) return []
    names.add(field.name)
    const held = pickField(current.filter((other) => other.name === field.name))!
    const item: VerifyItem = { key: keysOf(field).keys[0]!, status: 'omitted', uid: held.row.id }
    return [{ item, field: held }]
  })
}

const CASELESS = /^(address|bytes32)(\[\])?$/

const fold = (type: string, value: unknown): unknown => {
  if (!CASELESS.test(type)) return value
  if (typeof value === 'string') return lower(value)
  return Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? lower(v) : v)) : value
}

export const equalValues = (type: string, attested: unknown, shown: unknown): boolean =>
  changelogValuesEqual(fold(type, attested), fold(type, shown))

/**
 * An item `exempt` from the check's status is one that can't be compared by design (an encrypted
 * body). With nothing compared, the check didn't run.
 */
export function valuesCheck(items: VerifyItem[], exempt: ReadonlySet<VerifyItem>): VerifyCheck {
  const counted = items.filter((item) => !exempt.has(item))
  const compared = items.some((item) => item.status === 'passed')
  const worst = worstStatus(counted.map((item) => item.status))
  const status = worst === 'passed' && !compared ? 'not_checked' : worst
  const named = counted.filter((item) => item.status === status).map((item) => `${item.key}: ${item.detail}`)
  const encrypted = exempt.size > 0 ? '; encrypted content wasn\'t compared' : ''
  const detail =
    status === 'passed'
      ? `the values compared are the attested ones${encrypted}`
      : named.length > 0
        ? named.join('; ')
        : exempt.size > 0
          ? 'only encrypted content, which wasn\'t compared'
          : 'no value in the record has an attestation to compare with'
  return { status, detail, items }
}
