import {
  DEFAULT_EAS_CHAIN_ID,
  getEasChainDeployment,
  isSeedAttestation,
  type QueryModels,
  VERSION_SCHEMA_UID,
} from '@seedprotocol/eas/lite'

import { attestationsCheck, type Chain, confirmOnChain, Ledger, lower, openChain } from './checks/attestations.js'
import { type Currency, currencyCheck, newCurrency, newerVersion } from './checks/currency.js'
import { revocationCheck } from './checks/revocation.js'
import {
  type Link,
  type Reads,
  STORAGE_PROPERTY,
  storageCheck,
  transactionIdOf,
  urlTransactionId,
  versionAt,
  isLegacyUrl,
  modelOf,
  walkLink,
} from './checks/storage.js'
import {
  equalValues,
  type Field,
  fieldsOf,
  keysOfFields,
  matchKey,
  newestFirst,
  valuesCheck,
} from './checks/values.js'
import { type IndexerRow, readAttestations, ServiceError } from './eas/indexer.js'
import { coveredTime, currentProperties, readProperties, readSeedAt, type SeedAt } from './eas/seedAt.js'
import type { SeedVerification, VerifyCheck, VerifyItem, VerifySeedOptions } from './types.js'

/** As much of a `SeedRecord` from `@seedprotocol/query` as verifying reads. */
export type SeedRecordLike = {
  seedUid: string
  versionUid: string
  schemaName: string
  data: Readonly<Record<string, unknown>>
}

type Context = Reads & {
  chainId: number
  endpoint: string | undefined
  chain: Chain | undefined
  models: QueryModels | undefined
}

type Subject = {
  seedUid: string
  /** Undefined for a nested related object: its Version is the one at `asOf`. */
  versionUid: string | undefined
  schemaName: string
  data: Readonly<Record<string, unknown>>
  bodies: Readonly<Record<string, string | Uint8Array>>
}

const DEFAULT_GATEWAYS = ['https://arweave.net']

/** Keys query adds to a record that hold no value to show. */
const BOOKKEEPING = new Set(['timeCreated', 'schemaName', '_feedFieldStorageModels', '_feedListElementStorageModels'])

function cached<T>(read: (uid: string) => Promise<T>): (uid: string) => Promise<T> {
  const reads = new Map<string, Promise<T>>()
  return (uid) => {
    let found = reads.get(lower(uid))
    if (!found) reads.set(lower(uid), (found = read(uid)))
    return found
  }
}

function context(options: VerifySeedOptions): Context {
  const { asOf, signal, rpcUrl } = options
  if (asOf !== undefined && !Number.isFinite(asOf)) throw new RangeError(`asOf must be unix seconds, got ${asOf}`)
  const chainId = options.chainId ?? DEFAULT_EAS_CHAIN_ID
  const deployment = getEasChainDeployment(chainId)
  const endpoint = options.easEndpoint ?? deployment?.indexerUrl
  const io = { fetch: options.fetch ?? globalThis.fetch.bind(globalThis), signal }
  const gateways = options.gateways ?? DEFAULT_GATEWAYS
  const properties = new Map<string, Promise<IndexerRow[]>>()
  const seed = cached(async (uid) => {
    const found = await readSeedAt(endpoint!, uid, undefined, io)
    if (found?.version) properties.set(lower(found.version.id), Promise.resolve(found.allProperties))
    return found
  })
  return {
    asOf,
    chainId,
    endpoint,
    io,
    gateways,
    bases: [...gateways, ...(options.linkBases ?? [])],
    models: options.models,
    chain: rpcUrl ? openChain(rpcUrl, chainId, deployment?.easContractAddress, io) : undefined,
    seed,
    properties: (version) => {
      let read = properties.get(lower(version.id))
      if (!read) properties.set(lower(version.id), (read = readProperties(endpoint!, version, io)))
      return read
    },
  }
}

type Base = Pick<SeedVerification, 'seedUid' | 'versionUid' | 'chainId' | 'asOf' | 'related'>

const notChecked = (detail: string): VerifyCheck => ({ status: 'not_checked', detail })

/** A result for a seed nothing could be compared for. */
const unchecked = (base: Base, detail: string, attestations = notChecked(detail)): SeedVerification => ({
  ...base,
  attestations,
  values: notChecked(detail),
  storage: notChecked(detail),
  currency: notChecked(detail),
  revocation: notChecked(detail),
})

const broken = (base: Base, key: string, uid: string, detail: string): SeedVerification =>
  unchecked(base, detail, { status: 'failed', detail, items: [{ key, uid, status: 'failed', detail }] })

/** The Seed and Version to check, or the result when there is none. */
async function locate(
  subject: Subject,
  base: Base,
  context: Context,
): Promise<{ found: SeedAt; version: IndexerRow } | SeedVerification> {
  const endpoint = context.endpoint!
  const { seedUid, versionUid } = subject
  const found = await context.seed(seedUid)
  if (!found) {
    const [row] = await readAttestations(endpoint, [seedUid], context.io)
    return row && !isSeedAttestation(row)
      ? broken(base, 'seed', row.id, `${row.id} is not a Seed: it refers to ${row.refUID}`)
      : unchecked(base, `the EAS indexer has no seed ${seedUid}`)
  }
  if (versionUid === undefined) {
    const version = versionAt(found.versions, context.asOf ?? Number.POSITIVE_INFINITY)
    return version ? { found, version } : unchecked(base, `the EAS indexer has no Version of ${seedUid} by asOf`)
  }
  const version = found.versions.find((v) => lower(v.id) === lower(versionUid))
  if (version) return { found, version }
  const [row] = await readAttestations(endpoint, [versionUid], context.io)
  if (!row) return unchecked(base, `the EAS indexer has no Version ${versionUid}`)
  const reason =
    lower(row.refUID) !== lower(found.seed.id)
      ? `refers to ${row.refUID}, not to the seed`
      : lower(row.attester) !== lower(found.seed.attester)
        ? `is attested by ${row.attester}, not by ${found.seed.attester}`
        : lower(row.schemaId) !== VERSION_SCHEMA_UID
          ? 'is not a Version'
          : undefined
  // A Version of the seed that its own list lacks says nothing against the record.
  return reason
    ? broken(base, 'version', row.id, `${row.id} ${reason}`)
    : unchecked(base, `the EAS indexer doesn't list Version ${versionUid} under the seed`)
}

type Outcome = {
  status: VerifyItem['status']
  detail?: string
  encrypted?: boolean
  links: { key: string; link: Link }[]
  nested: { key: string; data: Record<string, unknown>; uid: string }[]
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The record's value for `key` against one attestation. */
async function compare(
  field: Field,
  key: string,
  subject: Subject,
  attester: string,
  ledger: Ledger,
  context: Context,
): Promise<Outcome> {
  const outcome: Outcome = { status: 'passed', links: [], nested: [] }
  const fail = (detail: string): Outcome => ({ ...outcome, status: 'failed', detail })
  const problem = field.unreadable ?? ledger.problem(field.row)
  if (problem) return { ...outcome, status: 'not_checked', detail: problem }
  const attested = field.record?.value
  if (attested === undefined) return fail(`attestation ${field.row.id} removed this value`)
  const shown = subject.data[key]
  const body = field.isList ? undefined : subject.bodies[key]
  const differs = `differs from attestation ${field.row.id}`
  if (!field.isRelation) {
    const actual = body === undefined ? shown : typeof body === 'string' ? body : new TextDecoder().decode(body)
    return equalValues(field.type, attested, actual) ? outcome : fail(differs)
  }
  if (field.isList && subject.bodies[key] !== undefined) {
    return { ...outcome, status: 'not_checked', detail: 'a body can\'t be given for a list' }
  }

  const uids = Array.isArray(attested) ? attested : [attested]
  if (shown !== undefined && field.isList && (!Array.isArray(shown) || shown.length !== uids.length)) return fail(differs)
  const elements: unknown[] = field.isList ? ((shown as unknown[] | undefined) ?? []) : [shown]
  const statuses: Link['value'][] = []
  const details: string[] = []
  for (const [i, uid] of uids.entries()) {
    const element = elements[i]
    const name = field.isList ? `${key}[${i}]` : key
    if (isObject(element)) {
      if (lower(String(element.seedUid ?? element.SeedUid ?? '')) !== lower(uid)) return fail(differs)
      outcome.nested.push({ key: name, data: element, uid })
    } else if (element !== undefined && typeof element !== 'string') {
      return fail(differs)
    }
    const request = { uid, shown: typeof element === 'string' ? element : undefined, body, attester, key: name }
    const link = await walkLink(request, ledger, context)
    outcome.links.push({ key: name, link })
    statuses.push(link.value)
    if (link.value !== 'passed' && link.detail) details.push(link.detail)
  }
  const status = statuses.includes('failed')
    ? 'failed'
    : statuses.includes('not_checked')
      ? 'not_checked'
      : statuses.includes('encrypted')
        ? 'not_checked'
        : 'passed'
  return {
    ...outcome,
    status,
    encrypted: status === 'not_checked' && !statuses.includes('not_checked'),
    detail: details.join('; ') || undefined,
  }
}

async function verifySubject(
  subject: Subject,
  context: Context,
  ancestors: ReadonlySet<string>,
): Promise<SeedVerification> {
  const base: Base = {
    seedUid: subject.seedUid,
    versionUid: subject.versionUid ?? '',
    chainId: context.chainId,
    asOf: context.asOf ?? 0,
    related: {},
  }
  if (!context.endpoint) {
    return unchecked(base, `no EAS endpoint is known for chain ${context.chainId}; pass easEndpoint`)
  }
  try {
    const located = await locate(subject, base, context)
    if (!('found' in located)) return located
    return await check(subject, base, located, context, ancestors)
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error
    return unchecked(base, error.message)
  }
}

async function check(
  subject: Subject,
  base: Base,
  { found, version }: { found: SeedAt; version: IndexerRow },
  context: Context,
  ancestors: ReadonlySet<string>,
): Promise<SeedVerification> {
  const { seed } = found
  const ledger = new Ledger()
  ledger.show(seed, 'seed')
  ledger.show(version, 'version')
  for (const row of found.versions) ledger.add(row, 'version')
  const rows = await context.properties(version)
  for (const row of rows) ledger.add(row, fieldsOf([row])[0]?.name ?? 'property')

  const asOf = context.asOf ?? coveredTime(version, rows)
  const result: Base = { ...base, versionUid: subject.versionUid ?? version.id, asOf }
  const items: VerifyItem[] = []
  const exempt = new Set<VerifyItem>()
  const stored: VerifyItem[] = []
  const currency: Currency = newCurrency()
  const nested: Outcome['nested'] = []

  // What is newer than the Version shown.
  const latest = newerVersion(found.versions, version)
  currency.latestVersionUid = latest?.id
  currency.patched = context.asOf !== undefined && rows.some((row) => !row.revoked && row.timeCreated > asOf)
  let latestRows = rows
  let latestRead = true
  if (latest) {
    try {
      latestRows = await context.properties(latest)
      for (const row of latestRows) ledger.add(row, fieldsOf([row])[0]?.name ?? 'property')
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error
      latestRead = false
      currency.unknown.push(error.message)
    }
  }

  const keysOf = keysOfFields(context.models, subject.schemaName || modelOf(seed))
  const current = fieldsOf(currentProperties(rows, asOf))
  const all = fieldsOf(rows)
  const newest = fieldsOf(currentProperties(latestRows, Number.POSITIVE_INFINITY))
  const shownNames = new Set<string>()
  const txIds = current.filter((field) => field.name === STORAGE_PROPERTY)

  const beforeAsOf = version.timeCreated <= asOf
  // A nested object pins no Version, so without `asOf` it may have been read from an earlier one.
  let earlierRead: Promise<Field[]> | undefined
  const earlier = (): Promise<Field[]> =>
    (earlierRead ??= (async () => {
      if (subject.versionUid !== undefined || context.asOf !== undefined) return []
      const fields: Field[] = []
      for (const v of found.versions.filter((v) => v.id !== version.id)) {
        for (const row of await context.properties(v)) {
          ledger.add(row, fieldsOf([row])[0]?.name ?? 'property')
          fields.push(...fieldsOf([row]))
        }
      }
      return fields
    })())
  const identity: Record<string, string | undefined> = {
    seedUid: seed.id,
    SeedUid: seed.id,
    versionUid: version.id,
    attester: seed.attester,
    Attester: seed.attester,
  }
  const keys = new Set([...Object.keys(subject.data), ...Object.keys(subject.bodies)])
  for (const key of keys) {
    const value = subject.data[key]
    const body = subject.bodies[key]
    if (value === undefined && body === undefined) continue
    // A property can be named like a key query adds; then it is checked as a property.
    const isProperty = matchKey(key, all, keysOf).kind !== 'none'
    if (BOOKKEEPING.has(key) && !isProperty) continue
    if (Object.hasOwn(identity, key) && !isProperty) {
      if (lower(String(value)) !== lower(identity[key]!)) {
        items.push({ key, status: 'failed', detail: `differs from ${identity[key]}` })
      }
      continue
    }
    if (!beforeAsOf) continue

    let match = matchKey(key, current, keysOf)
    // Attested only after `asOf`.
    const later = match.kind === 'none'
    if (later) match = matchKey(key, all, keysOf)
    if (match.kind === 'none') match = matchKey(key, await earlier(), keysOf)
    if (match.kind === 'ambiguous') {
      items.push({ key, status: 'not_checked', detail: 'ambiguous list key; pass models' })
      continue
    }
    if (match.kind === 'none') {
      // Query adds `arweaveUrl` to an image it expands, from the image's own transaction id.
      if (key === 'arweaveUrl' && txIds.length > 0) {
        if (txIds.some((field) => isLegacyUrl(String(value), field))) {
          items.push({ key, status: 'not_checked', detail: 'the URL holds the legacy bytes32 value' })
          continue
        }
        const id = urlTransactionId(String(value), context.bases)
        const ok = id !== undefined && txIds.some((field) => transactionIdOf(field) === id)
        items.push({ key, status: ok ? 'passed' : 'failed', detail: ok ? undefined : 'names another transaction' })
        continue
      }
      items.push({ key, status: 'unattested' })
      if (body !== undefined) stored.push({ key, status: 'not_checked', detail: 'no attestation names stored content' })
      continue
    }

    const { field } = match
    shownNames.add(field.name)
    let chosen = field
    let outcome = await compare(chosen, key, subject, seed.attester, ledger, context)
    // Without `asOf`, an earlier value on this Version passes and shows as outdated.
    if (outcome.status === 'failed' && (context.asOf === undefined || later)) {
      const others = [...all, ...(await earlier())]
        .filter((f) => f.name === field.name && f.row.id !== field.row.id)
        .sort(newestFirst)
      for (const other of others) {
        const tried = await compare(other, key, subject, seed.attester, ledger, context)
        if (tried.status !== 'passed') continue
        ;[chosen, outcome] = [other, tried]
        break
      }
    }

    // Attested after `asOf`: authentic, but not what was there then.
    if (later && outcome.status === 'passed') currency.changed.add(key)
    ledger.show(chosen.row, key)
    const item: VerifyItem = { key, status: outcome.status, uid: chosen.row.id }
    if (outcome.detail) item.detail = outcome.detail
    items.push(item)
    if (outcome.encrypted) exempt.add(item)
    for (const { key: name, link } of outcome.links) {
      for (const row of link.rows) ledger.show(row, `${name} storage`)
      if (link.storage) stored.push(link.storage)
      if (link.changed) currency.changed.add(key)
      if (link.unknown) currency.unknown.push(link.unknown)
    }
    nested.push(...outcome.nested)

    const now = newest.filter((f) => f.name === field.name).sort(newestFirst)[0]
    const gone = !now?.record || now.row.revoked
    if (latestRead && chosen.record && (gone || !equalValues(chosen.type, chosen.record.value, now.record!.value))) {
      currency.changed.add(key)
    }
  }

  for (const field of [...current].sort(newestFirst)) {
    if (!field.record || field.row.revoked || shownNames.has(field.name)) continue
    shownNames.add(field.name)
    items.push({ key: keysOf(field).keys[0]!, status: 'omitted', uid: field.row.id })
  }

  await verifyNested(nested, result, currency, context, new Set([...ancestors, lower(seed.id)]))

  const onChain = await confirmOnChain(context.chain, ledger)
  const late = beforeAsOf ? undefined : notChecked(`Version ${version.id} was made after asOf`)
  const attestations = attestationsCheck(ledger, onChain, seed.attester)
  return {
    ...result,
    ...(ledger.problem(seed) ? {} : { attester: seed.attester }),
    attestations,
    values: late && items.length === 0 ? late : valuesCheck(items, exempt),
    storage: late ?? storageCheck(stored),
    currency: late ?? currencyCheck(currency),
    revocation: revocationCheck(ledger, onChain),
  }
}

/** Checks each related object the record holds, once when two keys hold the same one. */
async function verifyNested(
  nested: Outcome['nested'],
  result: Base,
  currency: Currency,
  context: Context,
  ancestors: ReadonlySet<string>,
): Promise<void> {
  const seen = new Map<string, SeedVerification>()
  for (const { key, data, uid } of nested) {
    if (ancestors.has(lower(uid))) continue
    const same = JSON.stringify(data)
    let related = seen.get(same)
    if (!related) {
      const schemaName = typeof data.schemaName === 'string' ? data.schemaName : ''
      const subject = { seedUid: uid, versionUid: undefined, schemaName, data, bodies: {} }
      related = await verifySubject(subject, context, ancestors)
      seen.set(same, related)
      result.related[key] = related
    }
    const field = key.replace(/\[\d+\]$/, '')
    if (related.currency.status === 'failed') currency.changed.add(field)
    if (related.currency.status === 'not_checked') currency.unknown.push(`${key}: ${related.currency.detail}`)
  }
}

/**
 * Checks a record against EAS and the stored content against Arweave. Each check is reported on its
 * own; a request that fails leaves what depends on it `not_checked`.
 * @throws RangeError when `asOf` isn't a finite number
 */
export async function verifySeed(record: SeedRecordLike, options: VerifySeedOptions = {}): Promise<SeedVerification> {
  const { seedUid, versionUid, schemaName, data } = record
  const subject = { seedUid, versionUid, schemaName, data, bodies: options.bodies ?? {} }
  return verifySubject(subject, context(options), new Set())
}
