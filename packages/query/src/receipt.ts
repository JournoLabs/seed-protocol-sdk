/**
 * Receipts for what a page shows (`packages/verify/SPEC.md`): the Seed and Version, the property
 * attestations behind the values shown, and the related seeds. Built by reading EAS again at the
 * time the records were read and claiming only the values that match what was attested then.
 */
import { getEasReadChainId } from '@seedprotocol/eas'
import {
  changelogValuesEqual,
  recordFieldValue,
  recordKeysOf,
  type SeedReceipt,
} from '@seedprotocol/eas/lite'
import { getSeedAttestations } from './api.js'
import { tryCoerceJsonStringArray } from './listRelationKey.js'
import { modelListRelationKey } from './queryModels.js'
import type { SeedAttestations, SeedPropertyAttestation } from './seedAttestations.js'
import type { SeedRecord } from './types.js'

export type SeedReceiptRecord = Pick<SeedRecord, 'seedUid' | 'versionUid' | 'data' | 'readAt'>

export type SeedReceiptOptions = {
  /**
   * Unix seconds: when the records were read. Default each record's `readAt`. A record with
   * neither is a TypeError.
   */
  asOf?: number
  /** Default getEasReadChainId(). */
  chainId?: number
}

/** A key the record shows that the receipt doesn't claim, and why. */
export type LeftOutField = { key: string; reason: string }

export type SeedReceiptResult =
  | { receipt: SeedReceipt; leftOut: LeftOutField[] }
  | { receipt: null; reason: string }

const DIFFERS = 'differs from the attestation at asOf'
/** Task 3 replaces this with storage entries. */
const STORAGE_NOT_BUILT = 'stored content: not built yet'
const STORAGE_SCHEMAS = new Set(['html', 'image', 'file'])

const UID = /^0x[0-9a-f]{64}$/i
const isUid = (value: unknown): value is string => typeof value === 'string' && UID.test(value)
const lower = (uid: string) => uid.toLowerCase()

const noSeedReason = (uid: string, asOf: number) => `the EAS indexer has no Seed ${uid} at ${asOf}`
const indexerReason = (error: unknown) =>
  `couldn't read the EAS indexer: ${error instanceof Error ? error.message : String(error)}`

/** What one shown relation entry names. */
type ShownTarget =
  /** A seed by uid, or an expanded object with its `seedUid`. */
  | { kind: 'seed'; uid: string }
  /** A URL or body string in place of a stored seed: matched by transaction id (Task 3). */
  | { kind: 'content'; value: string }
  | { kind: 'other' }

function shownTarget(entry: unknown): ShownTarget {
  if (isUid(entry)) return { kind: 'seed', uid: lower(entry) }
  if (typeof entry === 'string') return { kind: 'content', value: entry }
  if (entry && typeof entry === 'object' && isUid((entry as { seedUid?: unknown }).seedUid)) {
    return { kind: 'seed', uid: lower((entry as { seedUid: string }).seedUid) }
  }
  return { kind: 'other' }
}

/** One attested field a shown key holds (SPEC.md "Fields and keys"). */
type HeldField = {
  property: SeedPropertyAttestation
  isList: boolean
  /** The value as a record holds it. */
  value: string | string[]
}

/**
 * The attestation each key of the attested record is held under: among the properties holding it,
 * the least `timeCreated`, then uid (SPEC.md "The attestation a key holds"). Read 1 leaves out
 * attestations revoked by `asOf` and removed values.
 */
function heldFields(attested: SeedAttestations): Map<string, HeldField> {
  const held = new Map<string, HeldField>()
  const ordered = [...attested.properties].sort(
    (a, b) => a.timeCreated - b.timeCreated || a.attestationUid.localeCompare(b.attestationUid),
  )
  for (const property of ordered) {
    const field = recordFieldValue(property.easName, property.easType, property.value)
    if (!field) continue
    const listKey = field.isList ? modelListRelationKey(property.easName, attested.record.schemaName) : undefined
    const names = [recordKeysOf(property.easName, field, listKey), recordKeysOf(property.easName, field)]
    for (const { key, alias } of names) {
      for (const name of alias ? [key, alias] : [key]) {
        if (!held.has(name)) held.set(name, { property, isList: field.isList, value: field.value })
      }
    }
  }
  return held
}

const CASELESS_TYPES = new Set(['address', 'bytes32'])

/** Addresses and `bytes32` values, compared without regard to case. */
function comparable(easType: string, value: unknown): unknown {
  if (!CASELESS_TYPES.has(easType.replace(/\[\]$/, ''))) return value
  if (typeof value === 'string') return value.toLowerCase()
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? v.toLowerCase() : v))
  return value
}

/** A relation entry shown, matched to the attested list: `n` is its attested position. */
type RelationEntry = {
  key: string
  field: HeldField
  n?: number
  target?: string
  shown: ShownTarget
  /** Names no seed the attestation names: left out, while the other entries stand. */
  unmatched?: true
}

/** One record's claims before related seeds are read. */
type Draft = {
  record: SeedReceiptRecord
  seedUid: string
  versionUid: string
  asOf: number
  /** By shown key, in the record's order: a property claim, relation entries, or a key left out. */
  keys: Array<
    | { kind: 'property'; claim: SeedReceipt['properties'][number] }
    | { kind: 'relation'; key: string; entries: RelationEntry[] }
    | { kind: 'leftOut'; leftOut: LeftOutField }
  >
}

/** Matches a shown relation value to the attested targets, entry by entry. */
function relationEntries(key: string, shown: unknown, field: HeldField): RelationEntry[] | null {
  const value = tryCoerceJsonStringArray(shown)
  if (!field.isList && Array.isArray(value)) return null
  const attested = (Array.isArray(field.value) ? field.value : [field.value]).map(lower)
  const used = new Set<number>()
  const entries: RelationEntry[] = []
  for (const entry of Array.isArray(value) ? value : [value]) {
    const target = shownTarget(entry)
    if (target.kind === 'other') {
      entries.push({ key, field, shown: target, unmatched: true })
      continue
    }
    if (target.kind === 'content') {
      // A single relation names one seed; a list's entry is matched by its content (Task 3).
      entries.push({ key, field, shown: target, ...(!field.isList && { n: 0, target: attested[0] }) })
      continue
    }
    const n = attested.findIndex((uid, i) => uid === target.uid && !used.has(i))
    if (n < 0) {
      entries.push({ key, field, shown: target, unmatched: true })
      continue
    }
    used.add(n)
    entries.push({ key, field, n, target: target.uid, shown: target })
  }
  return entries.sort((a, b) => (a.n ?? Infinity) - (b.n ?? Infinity))
}

function draftOf(record: SeedReceiptRecord, asOf: number, attested: SeedAttestations): Draft {
  const held = heldFields(attested)
  const draft: Draft = {
    record,
    seedUid: lower(record.seedUid),
    versionUid: lower(record.versionUid),
    asOf,
    keys: [],
  }
  // A key and its camelCase alias hold one attestation: when both show the same value, the first
  // one stands for both.
  const handled = new Map<string, unknown>()
  for (const [key, shown] of Object.entries(record.data)) {
    const field = held.get(key)
    // Keys no attestation holds (identity, app-computed) aren't claims.
    if (!field) continue
    const { property } = field
    const id = property.attestationUid
    if (handled.has(id) && changelogValuesEqual(handled.get(id), shown)) continue
    handled.set(id, shown)
    if (!property.isRelation) {
      if (!changelogValuesEqual(comparable(property.easType, shown), comparable(property.easType, field.value))) {
        draft.keys.push({ kind: 'leftOut', leftOut: { key, reason: DIFFERS } })
        continue
      }
      draft.keys.push({ kind: 'property', claim: { key, easName: property.easName, uid: lower(id) } })
      continue
    }
    const entries = relationEntries(key, shown, field)
    draft.keys.push(
      entries ? { kind: 'relation', key, entries } : { kind: 'leftOut', leftOut: { key, reason: DIFFERS } },
    )
  }
  return draft
}

/** Every attested target of the relations a record shows: read 2 reads them all. */
function targetsOf(draft: Draft): string[] {
  const targets: string[] = []
  for (const entry of draft.keys) {
    if (entry.kind !== 'relation') continue
    const value = entry.entries[0]?.field.value
    if (value !== undefined) targets.push(...(Array.isArray(value) ? value : [value]).map(lower))
  }
  return targets
}

/** A storage seed (SPEC.md "Stored content"): an Html, Image or File, or one with a current id. */
function isStorageSeed(target: SeedAttestations): boolean {
  return (
    STORAGE_SCHEMAS.has(target.record.schemaName) ||
    target.properties.some((p) => p.easName === 'storage_transaction_id')
  )
}

type Related = { related: SeedReceipt['related']; storage: SeedReceipt['storage']; leftOut: LeftOutField[] }

/**
 * The entries for one shown relation key, from read 2's `targets` (`null` when read 2 failed with
 * `failure`). Storage targets are where Task 3 builds `storage` entries.
 */
function relatedOf(
  draft: Draft,
  key: string,
  entries: RelationEntry[],
  targets: Map<string, SeedAttestations> | null,
  failure: string | undefined,
): Related {
  const out: Related = { related: [], storage: [], leftOut: [] }
  const leaveOut = (reason: string) => {
    if (!out.leftOut.some((l) => l.reason === reason)) out.leftOut.push({ key, reason })
  }
  for (const entry of entries) {
    if (entry.unmatched) {
      leaveOut(DIFFERS)
      continue
    }
    if (!targets) {
      leaveOut(failure!)
      continue
    }
    const target = entry.target && targets.get(entry.target)
    if (entry.shown.kind === 'content') {
      // Task 3: match the URL or body to the target's transaction id.
      leaveOut(target && !isStorageSeed(target) ? DIFFERS : STORAGE_NOT_BUILT)
      continue
    }
    if (!target) {
      leaveOut(noSeedReason(entry.target!, draft.asOf))
      continue
    }
    if (isStorageSeed(target)) {
      // Task 3: `{ key, uid, storageSeedUid, txId, sha256 }` from the target's storage_transaction_id.
      leaveOut(STORAGE_NOT_BUILT)
      continue
    }
    out.related.push({
      key: entry.field.isList ? `${key}[${entry.n}]` : key,
      seedUid: entry.target!,
      versionUid: lower(target.record.versionUid),
      asOf: draft.asOf,
    })
  }
  return out
}

function receiptOf(
  draft: Draft,
  chainId: number,
  targets: Map<string, SeedAttestations> | null,
  failure: string | undefined,
): SeedReceiptResult {
  const receipt: SeedReceipt = {
    v: 1,
    chainId,
    seedUid: draft.seedUid,
    versionUid: draft.versionUid,
    asOf: draft.asOf,
    properties: [],
    storage: [],
    related: [],
  }
  const leftOut: LeftOutField[] = []
  for (const entry of draft.keys) {
    if (entry.kind === 'property') receipt.properties.push(entry.claim)
    else if (entry.kind === 'leftOut') leftOut.push(entry.leftOut)
    else {
      const found = relatedOf(draft, entry.key, entry.entries, targets, failure)
      receipt.related.push(...found.related)
      receipt.storage.push(...found.storage)
      leftOut.push(...found.leftOut)
    }
  }
  return { receipt, leftOut }
}

function asOfOf(record: SeedReceiptRecord, options: SeedReceiptOptions): number {
  const asOf = options.asOf ?? record.readAt
  if (asOf === undefined) {
    throw new TypeError(
      `seedReceipt: Seed ${record.seedUid} has no readAt (it wasn't read from EAS); pass asOf`,
    )
  }
  if (!Number.isFinite(asOf) || asOf < 0) throw new RangeError(`asOf must be unix seconds, got ${asOf}`)
  // Attestation times are whole seconds, so the attestations made by `asOf` are those made by its floor.
  return Math.floor(asOf)
}

/** Receipts for records read at one `asOf`: one read of their seeds, one of their relation targets. */
async function receiptsAt(
  records: readonly SeedReceiptRecord[],
  asOf: number,
  chainId: number,
): Promise<SeedReceiptResult[]> {
  const results: Array<SeedReceiptResult | Draft> = records.map((record) => {
    for (const uid of [record.seedUid, record.versionUid]) {
      if (!isUid(uid)) return { receipt: null, reason: `${String(uid)} isn't an EAS uid` }
    }
    return { record, seedUid: lower(record.seedUid), versionUid: lower(record.versionUid), asOf, keys: [] }
  })
  const pending = () => results.filter((r): r is Draft => 'keys' in r)

  let seeds: Map<string, SeedAttestations>
  try {
    seeds = await getSeedAttestations([...new Set(pending().map((d) => d.seedUid))], { asOf })
  } catch (error) {
    const reason = indexerReason(error)
    return results.map((r) => ('keys' in r ? { receipt: null, reason } : r))
  }

  for (const [i, result] of results.entries()) {
    if (!('keys' in result)) continue
    const attested = seeds.get(result.seedUid)
    if (!attested) {
      results[i] = { receipt: null, reason: noSeedReason(result.seedUid, asOf) }
    } else if (lower(attested.record.versionUid) !== result.versionUid) {
      results[i] = { receipt: null, reason: `Version ${result.versionUid} was not the Seed's Version at ${asOf}` }
    } else {
      results[i] = draftOf(result.record, asOf, attested)
    }
  }

  const drafts = pending()
  const targetUids = [...new Set(drafts.flatMap(targetsOf))]
  let targets: Map<string, SeedAttestations> | null = new Map()
  let failure: string | undefined
  if (targetUids.length > 0) {
    try {
      targets = await getSeedAttestations(targetUids, { asOf })
    } catch (error) {
      targets = null
      failure = indexerReason(error)
    }
  }
  return results.map((r) => ('keys' in r ? receiptOf(r, chainId, targets, failure) : r))
}

/**
 * Receipts for records a page shows, in the order given. Each is read again from EAS at its
 * `asOf` (`options.asOf`, else the record's `readAt`); records that share one are read together,
 * in one request for their seeds and one for the seeds their relations name. A value shown is
 * claimed only when the attestation the key held at `asOf` holds it; keys no attestation holds are
 * skipped, and the rest are in `leftOut`. A seed that can't be described (indexer unreachable,
 * Seed unknown at `asOf`, Version not the Seed's at `asOf`) gives `{ receipt: null, reason }`.
 * Throws only for a bad argument: a TypeError for a record with no `asOf` or `readAt`, a
 * RangeError for an `asOf` that isn't unix seconds.
 */
export async function seedReceipts(
  records: readonly SeedReceiptRecord[],
  options: SeedReceiptOptions = {},
): Promise<SeedReceiptResult[]> {
  const asOfs = records.map((record) => asOfOf(record, options))
  const chainId = options.chainId ?? getEasReadChainId()
  const groups = new Map<number, number[]>()
  for (const [i, asOf] of asOfs.entries()) groups.set(asOf, [...(groups.get(asOf) ?? []), i])

  const results: SeedReceiptResult[] = new Array(records.length)
  await Promise.all(
    [...groups].map(async ([asOf, indexes]) => {
      const found = await receiptsAt(indexes.map((i) => records[i]!), asOf, chainId)
      indexes.forEach((index, j) => (results[index] = found[j]!))
    }),
  )
  return results
}

/** {@link seedReceipts} for one record. */
export async function seedReceipt(
  record: SeedReceiptRecord,
  options: SeedReceiptOptions = {},
): Promise<SeedReceiptResult> {
  const [result] = await seedReceipts([record], options)
  return result!
}
