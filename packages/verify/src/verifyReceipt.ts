/**
 * Checks each claim of a receipt against EAS and Arweave. The checks are those of `verifySeed`;
 * what differs is that the keys, uids and body hashes come from the receipt.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import {
  ARCHIVE_ANCHOR_SCHEMA_UID,
  LICENSE_OFFER_SCHEMA_UID,
  listRelationEasName,
  recordKeysOf,
  toCamelCase,
} from '@seedprotocol/eas/lite'

import { attestationsCheck, confirmOnChain, Ledger, lower } from './checks/attestations.js'
import { type Currency, currencyCheck, newCurrency, newerVersion } from './checks/currency.js'
import { addStored } from './checks/record.js'
import { revocationCheck } from './checks/revocation.js'
import {
  currentCandidate,
  type Link,
  modelOf,
  readStored,
  STORAGE_MODELS,
  STORAGE_PROPERTY,
  storageCheck,
  transactionIdOf,
  versionAt,
  walkLink,
} from './checks/storage.js'
import { equalValues, type Field, fieldsOf, pickField, valuesCheck } from './checks/values.js'
import { type IndexerRow, readAttestations, ServiceError } from './eas/indexer.js'
import { currentProperties, type SeedAt } from './eas/seedAt.js'
import { parseReceipt, type SeedReceipt } from './receipt.js'
import type { SeedVerification, VerifyCheck, VerifyItem, VerifyOptions } from './types.js'
import { type Base, type Context, context, locate, unchecked } from './verifySeed.js'

type StorageClaim = SeedReceipt['storage'][number]

/** A seed to check: the receipt itself, or one of its related entries, which claims no values. */
type Claims = Omit<SeedReceipt, 'v' | 'chainId' | 'asOf'> & { isRelated?: boolean }

const withoutIndex = (key: string): string => key.replace(/\[\d+\]$/, '')

/**
 * Whether a record can hold `field` under `key`. A List relation's EAS name is
 * `singular(key) + Model + Ids`, so without models any split that gives the name back will do.
 */
function heldUnder(field: Field, key: string): boolean {
  const { key: own, alias } = recordKeysOf(field.name, field)
  if (key === own || key === alias) return true
  if (!field.isList) return false
  const words = field.name.replace(/_ids$/, '').split('_')
  return words.slice(1).some((_, i) => {
    const model = words.slice(i + 1).map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    return listRelationEasName(toCamelCase(key), model.join('')) === field.name
  })
}

/** Whether `field` is the one of the `current` attestations a record holds under `key`. */
function isHeld(field: Field, key: string, current: readonly Field[]): boolean {
  const rivals = current.filter(
    (other) => other.name === field.name || (!other.isList && !field.isList && heldUnder(other, key)),
  )
  return pickField(rivals)?.row.id === field.row.id
}

const uidsOf = (field: Field): string[] => {
  const value = field.record?.value
  return value === undefined ? [] : (Array.isArray(value) ? value : [value]).map(lower)
}

/** The current relation a record holds under `key` that names `uid`, and the name `uid` goes by. */
function relationNaming(key: string, uid: string, current: readonly Field[]) {
  for (const field of current) {
    const base = withoutIndex(key)
    if (!field.isRelation || field.row.revoked || !heldUnder(field, base) || !isHeld(field, base, current)) continue
    const at = uidsOf(field).indexOf(uid)
    const index = /\[(\d+)\]$/.exec(key)?.[1]
    if (at === -1 || (index !== undefined && uidsOf(field)[Number(index)] !== uid)) continue
    return { field, name: field.isList ? `${base}[${index ?? at}]` : base }
  }
  return undefined
}

/** What the claims of one seed are checked against, and what the checks collect. */
type Run = {
  context: Context
  asOf: number
  seed: IndexerRow
  version: IndexerRow
  /** Every property attestation on the Version, and those current at `asOf`. */
  rows: IndexerRow[]
  current: Field[]
  ledger: Ledger
  currency: Currency
  values: VerifyItem[]
  stored: VerifyItem[]
  /** Claims the chain links or the attester rule refuse. */
  refused: VerifyItem[]
  /** The EAS names the claims account for. */
  named: Set<string>
  /** The attestations the claims rest on, by claimed key. */
  matched: { key: string; field: Field }[]
}

function refuse(run: Run, key: string, row: IndexerRow, detail: string): void {
  run.refused.push({ key, uid: row.id, status: 'failed', detail })
}

/** The item for a claimed uid that isn't among the Version's properties. */
async function elsewhere(run: Run, key: string, uid: string): Promise<VerifyItem> {
  const { context, seed, version } = run
  const [row] = await readAttestations(context.endpoint!, [uid], context.io)
  if (!row) return { key, uid, status: 'not_checked', detail: `the EAS indexer has no attestation ${uid}` }
  const fail = (detail: string): VerifyItem => ({ key, uid, status: 'failed', detail })
  const broken =
    lower(row.attester) !== lower(seed.attester)
      ? `is attested by ${row.attester}, not by ${seed.attester}`
      : lower(row.refUID) !== lower(version.id)
        ? `refers to ${row.refUID}, not to the Version`
        : undefined
  if (broken) {
    refuse(run, key, row, `${row.id} ${broken}`)
    return fail(`${row.id} ${broken}`)
  }
  const sidecar = [ARCHIVE_ANCHOR_SCHEMA_UID, LICENSE_OFFER_SCHEMA_UID].includes(lower(row.schemaId))
  return sidecar
    ? fail(`${row.id} is not a property attestation`)
    : { key, uid, status: 'not_checked', detail: `the indexer doesn't list ${uid} under the Version` }
}

async function checkProperty(run: Run, claim: SeedReceipt['properties'][number]): Promise<void> {
  const { ledger, current, asOf } = run
  const { key, uid, easName } = claim
  const row = run.rows.find((r) => lower(r.id) === uid)
  if (!row) {
    run.values.push(await elsewhere(run, key, uid))
    return
  }
  ledger.show(row, key)
  const [field] = fieldsOf([row])
  const item = (status: VerifyItem['status'], detail?: string): void => {
    run.values.push({ key, status, uid: row.id, ...(detail ? { detail } : {}) })
  }
  if (!field) return item('failed', `${row.id} names no field`)
  run.named.add(field.name)
  const problem = field.unreadable ?? ledger.problem(row)
  if (problem) return item('not_checked', problem)
  if (field.name !== easName) return item('failed', `${row.id} attests ${field.name}, not ${easName}`)
  if (!heldUnder(field, key)) return item('failed', `${field.name} is not held under ${key}`)
  if (row.timeCreated > asOf) return item('failed', `${row.id} was made after asOf`)
  const live = current.find((other) => other.row.id === row.id)
  if (live?.row.revoked) return item('failed', `${row.id} was revoked by asOf`)
  if (!live || !isHeld(live, key, current)) return item('failed', `${row.id} was superseded by asOf`)
  if (!field.record) return item('failed', `${row.id} holds no value`)
  item('passed')
  run.matched.push({ key, field })
}

/**
 * The claim that the Version holds `uid` under `key`: what a storage or related entry says beside
 * the content it names. Returns the name `uid` goes by, or undefined when the Version doesn't.
 */
function checkPointer(run: Run, key: string, uid: string): string | undefined {
  const found = relationNaming(key, uid, run.current)
  if (!found) return undefined
  const { field, name } = found
  const { row } = field
  run.named.add(field.name)
  run.ledger.show(row, key)
  run.matched.push({ key: withoutIndex(key), field })
  if (!run.values.some((item) => item.uid === row.id)) {
    const problem = run.ledger.problem(row)
    run.values.push(
      problem
        ? { key: name, status: 'not_checked', uid: row.id, detail: problem }
        : { key: name, status: 'passed', uid: row.id },
    )
  }
  return name
}

function follow(run: Run, key: string, link: Link): void {
  for (const row of link.rows) run.ledger.show(row, `${key} storage`)
  if (link.changed) run.currency.changed.add(withoutIndex(key))
  if (link.unknown) run.currency.unknown.push(link.unknown)
}

const walk = (run: Run, uid: string, key: string): Promise<Link> =>
  walkLink(
    { uid, shown: undefined, body: undefined, attester: run.seed.attester, key },
    run.ledger,
    run.context,
  )

const hex = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')

/** The item for one storage entry, under the name `key`. */
async function checkStorage(run: Run, claim: StorageClaim, key: string): Promise<VerifyItem> {
  const { context, seed, asOf, ledger } = run
  const { storageSeedUid, uid, txId } = claim
  const item = (status: VerifyItem['status'], detail: string): VerifyItem => ({ key, uid, status, detail })

  const found = await context.seed(storageSeedUid)
  if (!found) return item('not_checked', `the EAS indexer has no seed ${storageSeedUid}`)
  if (lower(found.seed.attester) !== lower(seed.attester)) {
    const detail = `the storage seed ${storageSeedUid} is attested by ${found.seed.attester}, not by ${seed.attester}`
    refuse(run, `${key} storage seed`, found.seed, detail)
    return item('failed', detail)
  }
  const version = versionAt(found.versions, asOf)
  if (!version) return item('not_checked', `the EAS indexer has no Version of ${storageSeedUid} by asOf`)
  const rows = await context.properties(version)
  const current = fieldsOf(currentProperties(rows, asOf))
  const claimed = current.find((field) => lower(field.row.id) === uid && field.name === STORAGE_PROPERTY)
  const notCurrent = `${uid} is not the storage_transaction_id of ${storageSeedUid} at asOf`
  if (!claimed) {
    if (rows.some((row) => lower(row.id) === uid)) return item('failed', notCurrent)
    const other = await elsewhere({ ...run, version }, key, uid)
    return other.status === 'not_checked' ? other : item('failed', notCurrent)
  }
  ledger.show(claimed.row, `${key} storage property`)
  if (claimed.row.revoked) return item('failed', `${uid} was revoked by asOf`)
  const attested = transactionIdOf(claimed)
  if (attested === undefined) return item('not_checked', 'no recoverable transaction id')
  if (currentCandidate(version, current)?.field.row.id !== claimed.row.id) {
    return item('failed', notCurrent)
  }
  if (attested !== txId) return item('failed', `${uid} attests ${attested}, not ${txId}`)

  const link = await walk(run, storageSeedUid, key)
  follow(run, key, link)
  const checked = link.storage
  if (!checked) return item('failed', `${storageSeedUid} holds no stored content`)
  if (checked.status !== 'passed') return checked
  const stored = await readStored(txId, undefined, context)
  if (typeof stored === 'string') return item('not_checked', stored)
  if (hex(sha256(stored.bytes)) !== claim.sha256) return item('failed', `the content of ${txId} has another sha256`)
  const encrypted = stored.header.tags.some((tag) => tag.name === 'Seed-Encryption')
  return encrypted ? item('passed', `${checked.detail}; encrypted content`) : checked
}

async function checkStorageClaims(run: Run, claims: readonly StorageClaim[]): Promise<void> {
  for (const claim of claims) {
    // A seed that is itself Html, an image or a file has no attestation pointing at its content.
    const own = claim.storageSeedUid === lower(run.seed.id)
    const name = own ? claim.key : checkPointer(run, claim.key, claim.storageSeedUid)
    if (name === undefined) {
      addStored(run.stored, {
        key: claim.key,
        uid: claim.uid,
        status: 'failed',
        detail: `the Version doesn't name ${claim.storageSeedUid} under ${claim.key}`,
      })
      continue
    }
    if (own) run.named.add(STORAGE_PROPERTY)
    const item = await checkStorage(run, claim, name)
    if (own && !run.values.some((other) => other.uid === claim.uid)) {
      run.values.push({ ...item })
    }
    addStored(run.stored, item)
  }
}

/**
 * Checks the stored content behind the values claimed that no storage entry covers, so a receipt
 * can't leave content unchecked by leaving its entry out.
 */
async function checkUnlistedContent(run: Run, claims: readonly StorageClaim[]): Promise<void> {
  const listed = new Set(claims.map((claim) => claim.storageSeedUid))
  const targets = run.matched.flatMap(({ key, field }) =>
    field.isRelation
      ? uidsOf(field).map((uid, i) => ({ uid, key: field.isList ? `${withoutIndex(key)}[${i}]` : key }))
      : [],
  )
  const self = lower(run.seed.id)
  if (STORAGE_MODELS.has(modelOf(run.seed)) || run.current.some((field) => field.name === STORAGE_PROPERTY)) {
    targets.push({ uid: self, key: STORAGE_PROPERTY })
  }
  for (const { uid, key } of targets) {
    if (listed.has(uid)) continue
    listed.add(uid)
    const link = await walk(run, uid, key)
    follow(run, key, link)
    if (link.storage) addStored(run.stored, link.storage)
  }
}

/** Checks each related seed on its own, and that the Version names it. */
async function checkRelated(run: Run, claims: SeedReceipt['related']): Promise<Record<string, SeedVerification>> {
  const results: Record<string, SeedVerification> = {}
  for (const [i, claim] of claims.entries()) {
    const name = checkPointer(run, claim.key, claim.seedUid)
    if (name === undefined) {
      const detail = `the Version doesn't name ${claim.seedUid} under ${claim.key}`
      run.values.push({ key: claim.key, status: 'failed', detail })
    }
    const related = await verifyClaims(
      { seedUid: claim.seedUid, versionUid: claim.versionUid, properties: [], storage: [], related: [], isRelated: true },
      { ...run.context, asOf: claim.asOf },
    )
    const key = name ?? claim.key
    results[key in results ? `${key}#${i}` : key] = related
    const field = withoutIndex(claim.key)
    if (related.currency.status === 'failed') run.currency.changed.add(field)
    if (related.currency.status === 'not_checked') run.currency.unknown.push(`${key}: ${related.currency.detail}`)
  }
  return results
}

/** The claim that the Version was the current one at `asOf`. */
function checkVersion(run: Run, versions: readonly IndexerRow[]): void {
  const { version, asOf } = run
  const then = versionAt(versions, asOf)
  const revoked = version.revoked && version.revocationTime <= asOf
  const detail =
    version.timeCreated > asOf
      ? `Version ${version.id} was made after asOf`
      : then && then.id !== version.id && (then.timeCreated > version.timeCreated || revoked)
        ? `Version ${version.id} was not current at asOf: ${then.id} was`
        : undefined
  if (detail) run.values.push({ key: 'versionUid', uid: version.id, status: 'failed', detail })
}

function omitted({ current, named }: Run): VerifyItem[] {
  const names = new Set(named)
  return current.flatMap((field) => {
    if (!field.record || field.row.revoked || names.has(field.name)) return []
    names.add(field.name)
    const uid = pickField(current.filter((other) => other.name === field.name))!.row.id
    return [{ key: recordKeysOf(field.name, field).key, status: 'omitted' as const, uid }]
  })
}

function valuesOf(items: VerifyItem[], isRelated: boolean): VerifyCheck {
  const check = valuesCheck(items, new Set())
  if (items.some((item) => item.status !== 'omitted')) return check
  // A receipt claims nothing about a related seed's values, so there is nothing that could fail.
  return isRelated
    ? { ...check, status: 'passed', detail: 'a receipt names no values of a related seed' }
    : { ...check, detail: 'the receipt names no values' }
}

function storageOf(items: VerifyItem[]): VerifyCheck {
  const check = storageCheck(items)
  return items.length === 0 ? { ...check, detail: 'the receipt names no stored content' } : check
}

function withRefused(check: VerifyCheck, refused: VerifyItem[]): VerifyCheck {
  if (refused.length === 0) return check
  const uids = new Set(refused.map((item) => item.uid))
  const detail = refused.map((item) => `${item.key}: ${item.detail}`).join('; ')
  return {
    status: 'failed',
    detail: check.status === 'failed' ? `${check.detail}; ${detail}` : detail,
    items: [...(check.items ?? []).filter((item) => !uids.has(item.uid)), ...refused],
  }
}

async function check(
  claims: Claims,
  base: Base,
  { found, version }: { found: SeedAt; version: IndexerRow },
  context: Context,
): Promise<SeedVerification> {
  const { seed } = found
  const asOf = context.asOf!
  const ledger = new Ledger()
  ledger.show(seed, 'seed')
  ledger.show(version, 'version')
  for (const row of found.versions) ledger.add(row, 'version')
  const rows = await context.properties(version)
  for (const row of rows) ledger.add(row, fieldsOf([row])[0]?.name ?? 'property')

  const currency = newCurrency()
  const latest = newerVersion(found.versions, version)
  currency.latestVersionUid = latest?.id
  currency.patched = rows.some((row) => !row.revoked && row.timeCreated > asOf)

  const run: Run = {
    context,
    asOf,
    seed,
    version,
    rows,
    current: fieldsOf(currentProperties(rows, asOf)),
    ledger,
    currency,
    values: [],
    stored: [],
    refused: [],
    named: new Set(),
    matched: [],
  }
  checkVersion(run, found.versions)
  for (const claim of claims.properties) await checkProperty(run, claim)
  await checkStorageClaims(run, claims.storage)
  const related = await checkRelated(run, claims.related)
  if (!claims.isRelated) await checkUnlistedContent(run, claims.storage)

  // What the claimed values have become.
  let latestRows: IndexerRow[] | undefined = rows
  if (latest) {
    try {
      latestRows = await context.properties(latest)
      for (const row of latestRows) ledger.add(row, fieldsOf([row])[0]?.name ?? 'property')
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error
      latestRows = undefined
      currency.unknown.push(error.message)
    }
  }
  const newest = latestRows && fieldsOf(currentProperties(latestRows, Number.POSITIVE_INFINITY))
  for (const { key, field } of run.matched) {
    const now = newest && pickField(newest.filter((f) => f.name === field.name))
    const gone = !now?.record || now.row.revoked
    if (newest && field.record && (gone || !equalValues(field.type, field.record.value, now.record!.value))) {
      currency.changed.add(key)
    }
  }

  const items = [...run.values, ...omitted(run)]
  // A uid with two rows vouches for nothing, wherever the second one turned up.
  const unreliable = [seed.id, version.id].some((uid) => ledger.conflicted(uid))
  for (const item of [...items, ...run.stored]) {
    if (item.status === 'omitted' || !(unreliable || (item.uid && ledger.conflicted(item.uid)))) continue
    item.status = 'not_checked'
    item.detail = 'the indexer gave two different rows under one uid'
  }

  const onChain = await confirmOnChain(context.chain, ledger)
  const attestations = withRefused(attestationsCheck(ledger, onChain, seed.attester), run.refused)
  return {
    ...base,
    related,
    ...(ledger.problem(seed) ? {} : { attester: seed.attester }),
    attestations,
    values: valuesOf(items, claims.isRelated === true),
    storage: storageOf(run.stored),
    currency: currencyCheck(currency),
    revocation: revocationCheck(ledger, onChain),
  }
}

async function verifyClaims(claims: Claims, context: Context): Promise<SeedVerification> {
  const { seedUid, versionUid } = claims
  const base: Base = { seedUid, versionUid, chainId: context.chainId, asOf: context.asOf!, related: {} }
  if (!context.endpoint) {
    return unchecked(base, `no EAS endpoint is known for chain ${context.chainId}; pass easEndpoint`)
  }
  try {
    const subject = { seedUid, versionUid, schemaName: '', data: {}, bodies: {} }
    const located = await locate(subject, base, context)
    return 'found' in located ? await check(claims, base, located, context) : located
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error
    return unchecked(base, error.message)
  }
}

/**
 * Checks the claims of a receipt against EAS and the stored content against Arweave. The chain is
 * the receipt's `chainId`, whatever `options.chainId` says. A claim the chain contradicts fails, one
 * that was true at `asOf` and has since changed fails `currency`, and a request that fails leaves
 * what depends on it `not_checked`.
 * @throws ReceiptError when `receipt` isn't a receipt
 */
export async function verifyReceipt(receipt: SeedReceipt, options: VerifyOptions = {}): Promise<SeedVerification> {
  const { chainId, asOf, ...claims } = parseReceipt(receipt)
  return verifyClaims(claims, context({ ...options, chainId, asOf }))
}
