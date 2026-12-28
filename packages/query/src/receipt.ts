/**
 * Receipts for what a page shows (`packages/verify/SPEC.md`): the Seed and Version, the property
 * attestations behind the values shown, the stored bodies and the related seeds. Built by reading
 * EAS again at the time the records were read and claiming only the values that match what was
 * attested then.
 */
import { getEasReadChainId } from '@seedprotocol/eas'
import {
  changelogValuesEqual,
  recordKeysOf,
  relationPropertyKey,
  storageTransactionIdOf,
  withoutReplacedLists,
  type SeedReceipt,
} from '@seedprotocol/eas/lite'
import { getSeedAttestations } from './api.js'
import { tryCoerceJsonStringArray } from './listRelationKey.js'
import { modelListRelationKey } from './queryModels.js'
import { shownContent, storedBodySha256s } from './receiptStorage.js'
import { recordFieldOf, type SeedAttestations, type SeedPropertyAttestation } from './seedAttestations.js'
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
const OTHER_CONTENT = 'shows other content than the attestation at asOf'
const NO_TX_ID = 'no recoverable transaction id'
/** A body in a list of Html: nothing says which of the attested bodies it is. */
const UNPLACED_BODY = 'shows a body without naming which attested entry it is'
const STORAGE_TX_ID = 'storage_transaction_id'
const STORAGE_SCHEMAS = new Set(['html', 'image', 'file'])

const UID = /^0x[0-9a-f]{64}$/i
const isUid = (value: unknown): value is string => typeof value === 'string' && UID.test(value)
const lower = (uid: string) => uid.toLowerCase()
const sameAddress = (a: string | undefined, b: string | undefined) => lower(a ?? '') === lower(b ?? '')

const noSeedReason = (uid: string, asOf: number) => `the EAS indexer has no Seed ${uid} at ${asOf}`
const noGatewayReason = (txId: string) => `no gateway served ${txId}`
const otherAttesterReason = (attester: string | undefined) =>
  `the storage seed is attested by ${attester ?? 'an unknown attester'}, not by the Seed's attester`
const indexerReason = (error: unknown) =>
  `couldn't read the EAS indexer: ${error instanceof Error ? error.message : String(error)}`

/** What one shown relation entry names. */
type ShownTarget =
  /** A seed by uid, or an expanded object with its `seedUid` (and the `versionUid` it shows, if any). */
  | { kind: 'seed'; uid: string; versionUid?: string }
  /** A URL or body string in place of a stored seed: matched by transaction id. */
  | { kind: 'content'; value: string }
  | { kind: 'other' }

function shownTarget(entry: unknown): ShownTarget {
  if (isUid(entry)) return { kind: 'seed', uid: lower(entry) }
  if (typeof entry === 'string') return { kind: 'content', value: entry }
  if (entry && typeof entry === 'object' && isUid((entry as { seedUid?: unknown }).seedUid)) {
    const { seedUid, versionUid } = entry as { seedUid: string; versionUid?: unknown }
    // A Version shown that isn't a uid can't be the attested one: kept as given so it differs.
    return {
      kind: 'seed',
      uid: lower(seedUid),
      ...(versionUid !== undefined && { versionUid: typeof versionUid === 'string' ? lower(versionUid) : String(versionUid) }),
    }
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
 * the least `timeCreated`, then uid (SPEC.md "The attestation a key holds"). A List attested under two
 * of its related model's names is held under the newest (ADR 0043). Read 1 leaves out
 * attestations revoked by `asOf` and removed values.
 */
function heldFields(attested: SeedAttestations): Map<string, HeldField> {
  const held = new Map<string, HeldField>()
  const listKeyOf = (property: SeedPropertyAttestation): string | undefined =>
    recordFieldOf(property)?.isList
      ? (modelListRelationKey(property.easName, attested.record.schemaName) ?? relationPropertyKey(property.easName, true))
      : undefined
  const current = withoutReplacedLists(attested.properties, listKeyOf, ({ attestationUid, timeCreated }) => ({
    id: attestationUid,
    timeCreated,
  }))
  const ordered = [...current].sort(
    (a, b) => a.timeCreated - b.timeCreated || a.attestationUid.localeCompare(b.attestationUid),
  )
  for (const property of ordered) {
    const field = recordFieldOf(property)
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

/** A storage entry whose body hash is still to be read. */
type PendingStorage = Omit<SeedReceipt['storage'][number], 'sha256'> & {
  /** The key the record shows it under, for `leftOut` when no gateway serves the body. */
  shownKey: string
}

/** One record's claims before related seeds are read. */
type Draft = {
  record: SeedReceiptRecord
  seedUid: string
  versionUid: string
  asOf: number
  /** The Seed's attester at `asOf`: a stored body is claimed only from its storage seeds. */
  attester?: string
  /** By shown key, in the record's order: a property claim, relation entries, or a key left out. */
  keys: Array<
    | { kind: 'property'; claim: SeedReceipt['properties'][number] }
    | { kind: 'relation'; key: string; entries: RelationEntry[] }
    | { kind: 'storage'; pending: PendingStorage }
    | { kind: 'leftOut'; leftOut: LeftOutField }
  >
}

/** A storage seed (SPEC.md "Stored content"): an Html, Image or File, or one with a current id. */
function isStorageSeed(seed: SeedAttestations): boolean {
  return STORAGE_SCHEMAS.has(seed.record.schemaName) || seed.properties.some((p) => p.easName === STORAGE_TX_ID)
}

/**
 * A storage seed's `storage_transaction_id` and the id it holds. When both schemas are current, the
 * one with a readable id; among several, the least `timeCreated`, then uid (SPEC.md "Stored content").
 */
function storageIdOf(seed: SeedAttestations): { property: SeedPropertyAttestation; txId: string } | undefined {
  const readable = seed.properties
    .filter((p) => p.easName === STORAGE_TX_ID && typeof p.value === 'string')
    .map((property) => ({ property, txId: storageTransactionIdOf(property.easType, property.value as string) }))
    .filter((found): found is { property: SeedPropertyAttestation; txId: string } => found.txId !== undefined)
    .sort(
      (a, b) =>
        a.property.timeCreated - b.property.timeCreated ||
        a.property.attestationUid.localeCompare(b.property.attestationUid),
    )
  return readable[0]
}

/**
 * The storage entry for `seed`'s body under `key`, or why there is none. A storage seed made by
 * another attester than the receipt's Seed (`seedAttester`) holds no body for it (SPEC.md "Checks").
 */
function storageEntryOf(
  seed: SeedAttestations,
  key: string,
  shownKey: string,
  seedAttester: string | undefined,
): { pending: PendingStorage } | { reason: string } {
  if (!sameAddress(seed.record.attester, seedAttester)) return { reason: otherAttesterReason(seed.record.attester) }
  const found = storageIdOf(seed)
  if (!found) return { reason: NO_TX_ID }
  return {
    pending: {
      key,
      uid: lower(found.property.attestationUid),
      storageSeedUid: lower(seed.record.seedUid),
      txId: found.txId,
      shownKey,
    },
  }
}

/** Html is the only stored content query hydrates into text. */
const holdsTextBody = (seed: SeedAttestations) => seed.record.schemaName === 'html'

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
      // A single relation names one seed; a list's entry is matched by its transaction id once the
      // targets are read.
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
  // A storage seed's own body is named by a storage entry, not a property claim.
  const self = isStorageSeed(attested)
    ? storageEntryOf(attested, STORAGE_TX_ID, STORAGE_TX_ID, attested.record.attester)
    : undefined
  // A shown id that isn't the attested one: the page shows other content, so there is no entry.
  let selfContradicted = false
  const draft: Draft = {
    record,
    seedUid: lower(record.seedUid),
    versionUid: lower(record.versionUid),
    asOf,
    attester: attested.record.attester,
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
    if (self && property.easName === STORAGE_TX_ID) {
      const txId = 'pending' in self ? self.pending.txId : undefined
      const same =
        typeof shown === 'string' &&
        (shown === txId || changelogValuesEqual(comparable(property.easType, shown), comparable(property.easType, field.value)))
      if (!same) {
        selfContradicted = true
        draft.keys.push({ kind: 'leftOut', leftOut: { key, reason: DIFFERS } })
      }
      continue
    }
    if (!property.isRelation) {
      if (!changelogValuesEqual(comparable(property.easType, shown), comparable(property.easType, field.value))) {
        draft.keys.push({ kind: 'leftOut', leftOut: { key, reason: DIFFERS } })
        continue
      }
      draft.keys.push({ kind: 'property', claim: { key, easName: property.easName, uid: lower(id) } })
      continue
    }
    const entries = relationEntries(key, shown, field)
    // An empty list shown for an attested one shows none of its entries.
    const attestedCount = Array.isArray(field.value) ? field.value.length : 1
    draft.keys.push(
      entries && (entries.length > 0 || attestedCount === 0)
        ? { kind: 'relation', key, entries }
        : { kind: 'leftOut', leftOut: { key, reason: DIFFERS } },
    )
  }
  if (self && !selfContradicted) {
    draft.keys.push(
      'pending' in self
        ? { kind: 'storage', pending: self.pending }
        : { kind: 'leftOut', leftOut: { key: STORAGE_TX_ID, reason: self.reason } },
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

/** One claim or left-out key of a record, in the record's order, before body hashes are read. */
type Part =
  | { kind: 'property'; claim: SeedReceipt['properties'][number] }
  | { kind: 'related'; entry: SeedReceipt['related'][number] }
  | { kind: 'storage'; pending: PendingStorage }
  | { kind: 'leftOut'; leftOut: LeftOutField }

/**
 * The parts for one shown relation key, from read 2's `targets` (`null` when read 2 failed with
 * `failure`). A target that is a storage seed gives a storage entry; a URL or body shown in its
 * place must name the transaction the target holds.
 */
function relatedOf(
  draft: Draft,
  key: string,
  entries: RelationEntry[],
  targets: Map<string, SeedAttestations> | null,
  failure: string | undefined,
): Part[] {
  const placed: Array<{ n: number; part: Part }> = []
  const leftOut: Part[] = []
  const leaveOut = (reason: string) => {
    if (!leftOut.some((p) => p.kind === 'leftOut' && p.leftOut.reason === reason)) {
      leftOut.push({ kind: 'leftOut', leftOut: { key, reason } })
    }
  }
  const isList = entries[0]?.field.isList ?? false
  const entryKey = (n: number) => (isList ? `${key}[${n}]` : key)
  const attested = (() => {
    const value = entries[0]?.field.value ?? []
    return (Array.isArray(value) ? value : [value]).map(lower)
  })()
  // Positions taken by entries matched by uid; content in a list takes the rest by transaction id.
  const used = new Set(entries.flatMap((e) => (e.n === undefined ? [] : [e.n])))

  for (const entry of entries) {
    if (entry.unmatched) {
      leaveOut(DIFFERS)
      continue
    }
    if (!targets) {
      leaveOut(failure!)
      continue
    }
    if (entry.shown.kind === 'content') {
      const shown = shownContent(entry.shown.value)
      if (entry.target === undefined) {
        // A list entry: the first unused attested position whose stored body the string names.
        const open = attested.flatMap((uid, n) => (used.has(n) ? [] : [{ uid, n, target: targets.get(uid) }]))
        const stored = open.filter((o) => !o.target || isStorageSeed(o.target))
        if (stored.length === 0) {
          // Every entry it could be is an ordinary seed: a string names none of them.
          leaveOut(DIFFERS)
          continue
        }
        if (shown.kind !== 'link') {
          const html = stored.some((o) => o.target && holdsTextBody(o.target))
          leaveOut(shown.kind === 'body' && html ? UNPLACED_BODY : OTHER_CONTENT)
          continue
        }
        const match = stored.find((o) => o.target && storageIdOf(o.target)?.txId === shown.txId)
        if (!match) {
          // An entry it could name but whose id we can't read gives the reason; else other content.
          const unknown = stored.find((o) => !o.target)
          const unreadable = stored.find((o) => o.target && !storageIdOf(o.target))
          leaveOut(
            unknown ? noSeedReason(unknown.uid, draft.asOf) : unreadable ? NO_TX_ID : OTHER_CONTENT,
          )
          continue
        }
        used.add(match.n)
        const made = storageEntryOf(match.target!, entryKey(match.n), key, draft.attester)
        if ('pending' in made) placed.push({ n: match.n, part: { kind: 'storage', pending: made.pending } })
        else leaveOut(made.reason)
        continue
      }
      const target = targets.get(entry.target)
      if (!target) {
        leaveOut(noSeedReason(entry.target, draft.asOf))
        continue
      }
      if (!isStorageSeed(target)) {
        leaveOut(DIFFERS)
        continue
      }
      const made = storageEntryOf(target, entryKey(entry.n!), key, draft.attester)
      if (!('pending' in made)) {
        leaveOut(made.reason)
        continue
      }
      // A link must name the attested transaction. Text counts only as an Html body, taken as read
      // from the transaction query hydrated it from; a record with no `readAt` came from the local
      // database, whose text may not be that transaction's body.
      const names =
        shown.kind === 'link'
          ? shown.txId === made.pending.txId
          : shown.kind === 'body' && holdsTextBody(target) && draft.record.readAt !== undefined
      if (!names) {
        leaveOut(OTHER_CONTENT)
        continue
      }
      placed.push({ n: entry.n!, part: { kind: 'storage', pending: made.pending } })
      continue
    }
    const target = targets.get(entry.target!)
    if (!target) {
      leaveOut(noSeedReason(entry.target!, draft.asOf))
      continue
    }
    // An expanded object showing another Version than the target's at asOf shows other values.
    const shownVersion = entry.shown.kind === 'seed' ? entry.shown.versionUid : undefined
    if (shownVersion !== undefined && shownVersion !== lower(target.record.versionUid)) {
      leaveOut(DIFFERS)
      continue
    }
    if (isStorageSeed(target)) {
      const made = storageEntryOf(target, entryKey(entry.n!), key, draft.attester)
      if ('pending' in made) placed.push({ n: entry.n!, part: { kind: 'storage', pending: made.pending } })
      else leaveOut(made.reason)
      continue
    }
    placed.push({
      n: entry.n!,
      part: {
        kind: 'related',
        entry: { key: entryKey(entry.n!), seedUid: entry.target!, versionUid: lower(target.record.versionUid), asOf: draft.asOf },
      },
    })
  }
  return [...placed.sort((a, b) => a.n - b.n).map((p) => p.part), ...leftOut]
}

function partsOf(draft: Draft, targets: Map<string, SeedAttestations> | null, failure: string | undefined): Part[] {
  return draft.keys.flatMap((entry): Part[] =>
    entry.kind === 'relation' ? relatedOf(draft, entry.key, entry.entries, targets, failure) : [entry],
  )
}

/** The receipt from a record's parts, with the body hashes read: a body no gateway served is left out. */
function receiptOf(draft: Draft, chainId: number, parts: Part[], hashes: Map<string, string>): SeedReceiptResult {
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
  for (const part of parts) {
    if (part.kind === 'property') receipt.properties.push(part.claim)
    else if (part.kind === 'related') receipt.related.push(part.entry)
    else if (part.kind === 'leftOut') leftOut.push(part.leftOut)
    else {
      const { shownKey, ...entry } = part.pending
      const sha256 = hashes.get(entry.txId)
      if (sha256) receipt.storage.push({ ...entry, sha256 })
      else leftOut.push({ key: shownKey, reason: noGatewayReason(entry.txId) })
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
  const parts = results.map((r) => ('keys' in r ? partsOf(r, targets, failure) : null))
  const txIds = parts.flatMap((p) => (p ?? []).flatMap((part) => (part.kind === 'storage' ? [part.pending.txId] : [])))
  const hashes = txIds.length > 0 ? await storedBodySha256s(txIds) : new Map<string, string>()
  return results.map((r, i) => ('keys' in r ? receiptOf(r, chainId, parts[i]!, hashes) : r))
}

/**
 * Receipts for records a page shows, in the order given. Each is read again from EAS at its
 * `asOf` (`options.asOf`, else the record's `readAt`); records that share one are read together,
 * in one request for their seeds and one for the seeds their relations name. A value shown is
 * claimed only when the attestation the key held at `asOf` holds it; keys no attestation holds are
 * skipped, and the rest are in `leftOut`. A stored body (Html, Image, File) shown by uid, URL or
 * hydrated text gets a `storage` entry with its SHA-256, from the upload's `Content-SHA-256` tag
 * (one tag request for all of them) or else from the bytes a read gateway serves; tag hashes are
 * kept in memory by transaction id. A body is claimed only from a storage seed by the Seed's
 * attester, and hydrated text only for a record with a `readAt`. A seed that can't be described
 * (indexer unreachable, Seed unknown at `asOf`, Version not the Seed's at `asOf`, a uid that isn't
 * one) gives `{ receipt: null, reason }`.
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
