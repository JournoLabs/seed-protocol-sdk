import {
  DEFAULT_EAS_CHAIN_ID,
  getEasChainDeployment,
  isSeedAttestation,
  type QueryModels,
  VERSION_SCHEMA_UID,
} from '@seedprotocol/eas/lite'

import type { DataItemHeader } from './arweave/dataItem.js'
import { readBody, readDataItemHeader } from './arweave/gateway.js'
import { attestationsCheck, type Chain, confirmOnChain, Ledger, lower, openChain } from './checks/attestations.js'
import { type Currency, currencyCheck, newCurrency, newerVersion } from './checks/currency.js'
import { evaluateRecord, type Nested, type Subject, type View } from './checks/record.js'
import { revocationCheck } from './checks/revocation.js'
import { modelOf, type Reads, storageCheck, versionAt } from './checks/storage.js'
import { equalValues, fieldsOf, keysOfFields, matchKey, pickField, valuesCheck } from './checks/values.js'
import { DEFAULT_GATEWAYS } from './checks/urls.js'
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

export type Context = Reads & {
  chainId: number
  endpoint: string | undefined
  chain: Chain | undefined
  models: QueryModels | undefined
}

function cached<T>(read: (uid: string) => Promise<T>): (uid: string) => Promise<T> {
  const reads = new Map<string, Promise<T>>()
  return (uid) => {
    let found = reads.get(lower(uid))
    if (!found) reads.set(lower(uid), (found = read(uid)))
    return found
  }
}

export function context(options: VerifySeedOptions): Context {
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
  const headers = new Map<string, Promise<DataItemHeader | null>>()
  const bodies = new Map<string, Promise<Uint8Array>>()
  const once = <T>(reads: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> => {
    let found = reads.get(key)
    if (!found) reads.set(key, (found = read()))
    return found
  }
  return {
    header: (gateway, txId) => once(headers, `${gateway} ${txId}`, () => readDataItemHeader([gateway], txId, io)),
    body: (gateway, txId) => once(bodies, `${gateway} ${txId}`, () => readBody([gateway], txId, io)),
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

export type Base = Pick<SeedVerification, 'seedUid' | 'versionUid' | 'chainId' | 'asOf' | 'related'>

const notChecked = (detail: string): VerifyCheck => ({ status: 'not_checked', detail })

/** A result for a seed nothing could be compared for. */
export const unchecked = (base: Base, detail: string, attestations = notChecked(detail)): SeedVerification => ({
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
export async function locate(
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

  /** A Version's properties, and which of them were current. */
  const viewOf = async (of: IndexerRow): Promise<View> => {
    const rows = await context.properties(of)
    for (const row of rows) ledger.add(row, fieldsOf([row])[0]?.name ?? 'property')
    const current = currentProperties(rows, context.asOf ?? coveredTime(of, rows))
    return { version: of, all: fieldsOf(rows), current: fieldsOf(current) }
  }
  const rows = await context.properties(version)
  const asOf = context.asOf ?? coveredTime(version, rows)
  const result: Base = { ...base, versionUid: subject.versionUid ?? version.id, asOf }
  const currency: Currency = newCurrency()

  // What is newer than the Version shown.
  const latest = newerVersion(found.versions, version)
  currency.latestVersionUid = latest?.id
  currency.patched = context.asOf !== undefined && rows.some((row) => !row.revoked && row.timeCreated > asOf)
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

  const keysOf = keysOfFields(context.models, subject.schemaName || modelOf(seed))
  const beforeAsOf = version.timeCreated <= asOf
  const env = { subject, seed, ledger, reads: context, keysOf, hasModels: context.models !== undefined }
  const earlier = found.versions.slice(0, found.versions.findIndex((v) => v.id === version.id)).reverse()
  const evaluation = beforeAsOf ? await evaluateRecord(version, earlier, viewOf, env) : undefined

  const identity: Record<string, string> = {
    seedUid: seed.id,
    SeedUid: seed.id,
    versionUid: version.id,
    attester: seed.attester,
    Attester: seed.attester,
  }
  const all = fieldsOf(rows)
  const items: VerifyItem[] = Object.entries(identity).flatMap(([key, expected]) => {
    const value = subject.data[key]
    const skip = value === undefined || matchKey(key, all, keysOf).kind !== 'none'
    return skip || lower(String(value)) === lower(expected)
      ? []
      : [{ key, status: 'failed' as const, detail: `differs from ${expected}` }]
  })
  items.push(...(evaluation?.items ?? []))

  for (const { row, key } of evaluation?.shown ?? []) ledger.show(row, key)
  const newest = latestRows && fieldsOf(currentProperties(latestRows, Number.POSITIVE_INFINITY))
  for (const { key, field } of evaluation?.matched ?? []) {
    const now = newest && pickField(newest.filter((f) => f.name === field.name))
    const gone = !now?.record || now.row.revoked
    if (newest && field.record && (gone || !equalValues(field.type, field.record.value, now.record!.value))) {
      currency.changed.add(key)
    }
  }
  for (const { key, link } of evaluation?.links ?? []) {
    if (link.changed) currency.changed.add(key)
    if (link.unknown) currency.unknown.push(link.unknown)
  }

  await verifyNested(evaluation?.nested ?? [], result, currency, context, new Set([...ancestors, lower(seed.id)]))

  // A uid with two rows vouches for nothing, wherever the second one turned up.
  const unreliable = [seed.id, version.id].some((uid) => ledger.conflicted(uid))
  const stored = evaluation?.stored ?? []
  for (const item of [...items, ...stored]) {
    const uids = [...(item.uid ? [item.uid] : []), ...(evaluation?.relies.get(item) ?? [])]
    if (item.status === 'omitted' || !(unreliable || uids.some((uid) => ledger.conflicted(uid)))) continue
    item.status = 'not_checked'
    item.detail = 'the indexer gave two different rows under one uid'
  }

  const onChain = await confirmOnChain(context.chain, ledger)
  const late = beforeAsOf ? undefined : notChecked(`Version ${version.id} was made after asOf`)
  return {
    ...result,
    ...(ledger.problem(seed) ? {} : { attester: seed.attester }),
    attestations: attestationsCheck(ledger, onChain, seed.attester),
    values: late && items.length === 0 ? late : valuesCheck(items, evaluation?.exempt ?? new Set()),
    storage: late ?? storageCheck(stored),
    currency: late ?? currencyCheck(currency),
    revocation: revocationCheck(ledger, onChain),
  }
}

/** Checks each related object the record holds, once when two keys hold the same one. */
async function verifyNested(
  nested: Nested[],
  result: Base,
  currency: Currency,
  context: Context,
  ancestors: ReadonlySet<string>,
): Promise<void> {
  const seen = new Map<unknown, SeedVerification>()
  for (const { key, data, uid, item } of nested) {
    // A reference back up is compared, and nothing under it is followed.
    const shallow = ancestors.has(lower(uid))
    const same = sameObject(data)
    let related = seen.get(same)
    if (!related) {
      const schemaName = typeof data.schemaName === 'string' ? data.schemaName : ''
      const subject = { seedUid: uid, versionUid: undefined, schemaName, data, bodies: {}, shallow }
      related = await verifySubject(subject, context, ancestors)
      seen.set(same, related)
      result.related[key] = related
    }
    if (shallow && related.values.status === 'not_checked' && item.status === 'passed') {
      item.status = 'not_checked'
      item.detail = `the object for ${uid} couldn't be compared`
    }
    const field = key.replace(/\[\d+\]$/, '')
    if (related.currency.status === 'failed') currency.changed.add(field)
    if (related.currency.status === 'not_checked') currency.unknown.push(`${key}: ${related.currency.detail}`)
  }
}

/** Equal for objects with equal content; an object that can't be serialised only equals itself. */
function sameObject(data: Record<string, unknown>): unknown {
  try {
    return JSON.stringify(data)
  } catch {
    return data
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
