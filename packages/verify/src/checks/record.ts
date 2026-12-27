/** A record's keys against one Version of its seed, and which Version that should be. */
import type { IndexerRow } from '../eas/indexer.js'
import { ServiceError } from '../eas/indexer.js'
import type { ItemStatus, VerifyItem } from '../types.js'
import { type Ledger, lower, worstStatus } from './attestations.js'
import {
  type Candidate,
  candidatesOn,
  checkContent,
  currentCandidate,
  type Link,
  modelOf,
  type Reads,
  STORAGE_MODELS,
  STORAGE_PROPERTY,
  transactionIdOf,
  recordUrlProblem,
  walkLink,
} from './storage.js'
import { arweaveUrl, namesContent, untrusted } from './urls.js'
import { equalValues, type Field, type KeysOf, matchKey, newestFirst, omittedFields, pickField } from './values.js'

export type Subject = {
  seedUid: string
  /** Undefined for a nested related object: its Version is the one at `asOf`. */
  versionUid: string | undefined
  schemaName: string
  data: Readonly<Record<string, unknown>>
  bodies: Readonly<Record<string, string | Uint8Array>>
  /** A nested object pointing back up: the objects under it aren't checked. */
  shallow?: boolean
}

export type View = {
  version: IndexerRow
  /** Every property attestation on the Version. */
  all: Field[]
  /** The current ones. */
  current: Field[]
}

export type Env = {
  subject: Subject
  seed: IndexerRow
  ledger: Ledger
  reads: Reads
  keysOf: KeysOf
  /** Whether the record's keys are matched with the app's models. */
  hasModels: boolean
}

export type Nested = { key: string; data: Record<string, unknown>; uid: string; item: VerifyItem }

export type Evaluation = {
  items: VerifyItem[]
  /** Items that can't be compared by design. */
  exempt: Set<VerifyItem>
  stored: VerifyItem[]
  /** Attestations each item rests on beyond its own `uid`. */
  relies: Map<VerifyItem, string[]>
  links: { key: string; link: Link }[]
  nested: Nested[]
  /** The attestation each compared key holds. */
  matched: { key: string; field: Field }[]
  /** Attestations to check for revocation and on chain. */
  shown: { row: IndexerRow; key: string }[]
}

/** Keys query adds to a record that hold no value to show. */
const BOOKKEEPING = new Set([
  'timeCreated',
  'schemaName',
  'readAt',
  '_feedFieldStorageModels',
  '_feedListElementStorageModels',
])
/** Keys query adds that name the seed, its Version and its author. */
export const IDENTITY = new Set(['seedUid', 'SeedUid', 'versionUid', 'attester', 'Attester'])
/** Keys query hydrates a stored body into. */
const BODY_KEYS = new Set(['html', 'Html', 'body', 'Body', 'content', 'Content'])

export const isRecordMetadata = (key: string): boolean => BOOKKEEPING.has(key) || IDENTITY.has(key)

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Keeps one storage item per key, the worse one. */
export function addStored(stored: VerifyItem[], item: VerifyItem): void {
  const at = stored.findIndex((other) => other.key === item.key)
  if (at === -1) stored.push(item)
  else if (worstStatus([stored[at]!.status, item.status]) !== stored[at]!.status) stored[at] = item
}

const statusOf = (value: Link['value']): ItemStatus => (value === 'encrypted' ? 'not_checked' : value)

type Outcome = {
  status: ItemStatus
  detail?: string
  encrypted?: boolean
  links: { key: string; link: Link }[]
  nested: Omit<Nested, 'item'>[]
}

/** A link a record holds to its own stored content, as query adds `arweaveUrl` to an image. */
function compareOwnUrl(field: Field, value: unknown, { reads }: Env): Outcome {
  const outcome: Outcome = { status: 'passed', links: [], nested: [] }
  const url = typeof value === 'string' ? arweaveUrl(value, reads.bases) : undefined
  if (!url) return { ...outcome, status: 'failed', detail: 'is not a link to stored content' }
  if (!url.trusted) return { ...outcome, status: 'failed', detail: untrusted(url) }
  const txId = transactionIdOf(field)
  const raw = field.record?.value
  const word = url.target.startsWith('0x') && namesContent(url, undefined, raw)
  if (txId !== undefined && namesContent(url, txId, raw)) return outcome
  return word
    ? { ...outcome, status: 'not_checked', detail: 'no recoverable transaction id' }
    : { ...outcome, status: 'failed', detail: 'names another transaction' }
}

/** The record's value for `key` against one attestation. */
async function compare(field: Field, key: string, env: Env): Promise<Outcome> {
  const { subject, ledger, reads, seed, keysOf } = env
  const outcome: Outcome = { status: 'passed', links: [], nested: [] }
  const fail = (detail: string): Outcome => ({ ...outcome, status: 'failed', detail })
  const problem = field.unreadable ?? ledger.problem(field.row)
  if (problem) return { ...outcome, status: 'not_checked', detail: problem }
  const attested = field.record?.value
  if (attested === undefined) return fail(`attestation ${field.row.id} removed this value`)
  const shown = subject.data[key]
  if (key === 'arweaveUrl' && field.name === STORAGE_PROPERTY) return compareOwnUrl(field, shown, env)
  // A body given for `storage_transaction_id` is the content it names, not the id.
  const body = field.isList || field.name === STORAGE_PROPERTY ? undefined : subject.bodies[key]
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
  const values: Link['value'][] = []
  const details: string[] = []
  for (const [i, uid] of uids.entries()) {
    const element = elements[i]
    const index = field.isList ? `[${i}]` : ''
    if (isObject(element)) {
      if (lower(String(element.seedUid ?? element.SeedUid ?? '')) !== lower(uid)) return fail(differs)
      if (subject.shallow) {
        values.push('not_checked')
        details.push('objects under a reference back up aren\'t checked')
        continue
      }
      outcome.nested.push({ key: `${key}${index}`, data: element, uid })
    } else if (element !== undefined && typeof element !== 'string') {
      return fail(differs)
    }
    // Both spellings of a key share one storage item.
    const name = `${keysOf(field).keys[0]}${index}`
    const request = { uid, shown: typeof element === 'string' ? element : undefined, body, attester: seed.attester, key: name }
    const link = await walkLink(request, ledger, reads)
    outcome.links.push({ key: name, link })
    values.push(link.value)
    if (link.value !== 'passed' && link.detail) details.push(link.detail)
  }
  const status = values.includes('failed') ? 'failed' : worstStatus(values.map(statusOf))
  return {
    ...outcome,
    status,
    encrypted: status === 'not_checked' && !values.includes('not_checked'),
    detail: details.join('; ') || undefined,
  }
}

/** The attestation a key holds, or the item that says there is none to compare. */
function attestedBy(key: string, view: View, env: Env): Field | VerifyItem {
  const find = (fields: Field[]) => {
    const match = matchKey(key, fields, env.keysOf)
    if (match.kind !== 'none' || key !== 'arweaveUrl') return match
    const own = pickField(fields.filter((field) => field.name === STORAGE_PROPERTY))
    return own ? ({ kind: 'match', field: own } as const) : match
  }
  const match = find(view.current)
  if (match.kind === 'match') return match.field
  if (match.kind === 'ambiguous') return { key, status: 'not_checked', detail: 'ambiguous list key; pass models' }
  // Values are those current at `asOf`, so one first attested later wasn't what was there.
  if (env.reads.asOf !== undefined && find(view.all).kind !== 'none') {
    return { key, status: 'failed', detail: 'not attested at asOf' }
  }
  return { key, status: 'unattested' }
}

type Content = { key: string; content: string | Uint8Array }

/** The stored content of a seed that is itself Html, an image or a file. */
async function checkOwnContent(
  view: View,
  contents: Content[],
  matched: Field | undefined,
  env: Env,
  evaluation: Evaluation,
): Promise<void> {
  const { items, exempt, stored, relies, links, shown } = evaluation
  const txId = matched && transactionIdOf(matched)
  const candidate = txId
    ? { field: matched!, version: view.version, txId }
    : currentCandidate(view.version, view.current)
  if (!candidate) {
    const detail = 'no recoverable transaction id'
    addStored(stored, { key: STORAGE_PROPERTY, status: 'not_checked', detail })
    for (const { key } of contents) items.push({ key, status: 'not_checked', detail })
    return
  }
  // Without `asOf`, a body may be the one an earlier id on the Version named.
  const others =
    env.reads.asOf === undefined
      ? candidatesOn(view.version, view.all.map((field) => field.row)).filter((c) => c.field.row.id !== candidate.field.row.id)
      : []
  const check = async (of: Candidate, content: Content['content'] | undefined): Promise<Link> => {
    try {
      return await checkContent(env.seed, of, content, env.ledger, env.reads, STORAGE_PROPERTY)
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error
      return { value: 'not_checked', detail: error.message, rows: [], changed: false }
    }
  }
  for (const content of contents.length > 0 ? contents : [undefined]) {
    let used = candidate
    let link = await check(used, content?.content)
    for (const other of link.value === 'failed' ? others : []) {
      const tried = await check(other, content?.content)
      // An earlier envelope can't vouch for the text shown.
      if (tried.value !== 'passed' && tried.value !== 'not_checked') continue
      ;[used, link] = [other, { ...tried, changed: true }]
      break
    }
    shown.push({ row: used.field.row, key: STORAGE_PROPERTY })
    if (link.storage) addStored(stored, link.storage)
    links.push({ key: content?.key ?? STORAGE_PROPERTY, link })
    if (!content) continue
    const item: VerifyItem = { key: content.key, status: statusOf(link.value), uid: used.field.row.id }
    if (link.value !== 'passed') item.detail = link.detail
    // A body given for the key doesn't excuse a URL the record holds beside it.
    const held = env.subject.data[content.key]
    const problem =
      env.subject.bodies[content.key] !== undefined && typeof held === 'string'
        ? recordUrlProblem(held, content.content, used, env.reads.bases)
        : undefined
    if (problem) Object.assign(item, { status: 'failed', detail: problem })
    items.push(item)
    relies.set(item, [env.seed.id, view.version.id])
    if (!problem && link.value === 'encrypted') exempt.add(item)
  }
}

/** Two keys for one storage seed must hold what one of its Versions held. */
function refuseMixedVersions(used: { item: VerifyItem; uid: string; link: Link }[]): void {
  for (const uid of new Set(used.map((entry) => entry.uid))) {
    const entries = used.filter((entry) => entry.uid === uid)
    if (new Set(entries.map((entry) => entry.link.version!.used)).size < 2) continue
    for (const { item, link } of entries) {
      if (link.version!.used === link.version!.current) continue
      item.status = 'failed'
      item.detail = `mixes Versions of the storage seed ${uid}`
    }
  }
}

async function evaluate(view: View, env: Env): Promise<Evaluation> {
  const { subject, seed, reads, keysOf } = env
  const evaluation: Evaluation = {
    items: [],
    exempt: new Set(),
    stored: [],
    relies: new Map(),
    links: [],
    nested: [],
    matched: [],
    shown: [],
  }
  const { items, exempt, stored, relies, links, nested, matched, shown } = evaluation
  const isStorage =
    STORAGE_MODELS.has(modelOf(seed)) || view.current.some((field) => field.name === STORAGE_PROPERTY)
  const contents: Content[] = []
  const names = new Set<string>()
  const storageVersions: Parameters<typeof refuseMixedVersions>[0] = []
  let ownId: Field | undefined

  for (const key of new Set([...Object.keys(subject.data), ...Object.keys(subject.bodies)])) {
    const value = subject.data[key]
    const body = subject.bodies[key]
    if (value === undefined && body === undefined) continue
    // A property can be named like a key query adds; then it is checked as a property.
    if (isRecordMetadata(key) && matchKey(key, view.all, keysOf).kind === 'none') continue
    const found = attestedBy(key, view, env)
    if (!('row' in found)) {
      const text = body ?? (BODY_KEYS.has(key) && typeof value === 'string' ? value : undefined)
      if (isStorage && found.status === 'unattested' && text !== undefined) {
        contents.push({ key, content: text })
        continue
      }
      items.push(found)
      if (body !== undefined) {
        addStored(stored, { key, status: 'not_checked', detail: 'no attestation names stored content' })
      }
      continue
    }

    // A body for a key the record leaves out: the content is checked, and the attested id is omitted.
    if (value === undefined && found.name === STORAGE_PROPERTY) {
      contents.push({ key, content: body! })
      continue
    }
    names.add(found.name)
    let field = found
    let outcome = await compare(field, key, env)
    // Without `asOf`, an earlier attestation on the Version passes and shows as outdated.
    if (outcome.status === 'failed' && reads.asOf === undefined) {
      const earlier = view.all.filter((f) => f.name === found.name && f.row.id !== found.row.id).sort(newestFirst)
      let unsure: string | undefined
      for (const other of earlier) {
        const tried = await compare(other, key, env)
        if (tried.status === 'not_checked') unsure = tried.detail
        if (tried.status !== 'passed') continue
        ;[field, outcome] = [other, tried]
        break
      }
      // A failed request must not turn an earlier value into a changed one.
      if (outcome.status === 'failed' && unsure) {
        outcome = { ...outcome, status: 'not_checked', detail: `an earlier attestation may hold this value: ${unsure}` }
      }
    }

    const item: VerifyItem = { key, status: outcome.status, uid: field.row.id }
    if (outcome.detail) item.detail = outcome.detail
    items.push(item)
    if (outcome.encrypted) exempt.add(item)
    matched.push({ key, field })
    shown.push({ row: field.row, key })
    if (field.name === STORAGE_PROPERTY) {
      if (outcome.status === 'passed' && key !== 'arweaveUrl') ownId = field
      if (body !== undefined) contents.push({ key, content: body })
    }
    for (const { key: name, link } of outcome.links) {
      links.push({ key, link })
      relies.set(item, [...(relies.get(item) ?? []), ...link.rows.map((row) => row.id)])
      for (const row of link.rows) shown.push({ row, key: `${name} storage` })
      if (link.storage) addStored(stored, link.storage)
      if (link.version) storageVersions.push({ item, uid: lower(link.rows[0]!.id), link })
    }
    nested.push(...outcome.nested.map((entry) => ({ ...entry, item })))
  }

  refuseMixedVersions(storageVersions)
  if (isStorage) await checkOwnContent(view, contents, ownId, env, evaluation)

  const omitted = omittedFields(view.current, names, keysOf)
  items.push(...omitted.map(({ item }) => item))
  const omittedList = omitted.some(({ field }) => field.isList)
  // Without models, a list the app keys through them looks like a computed field.
  if (!env.hasModels && omittedList) {
    for (const item of items) {
      const value = subject.data[item.key]
      if (item.status !== 'unattested' || !Array.isArray(value) || !value.every((v) => typeof v === 'string')) continue
      item.status = 'not_checked'
      item.detail = 'pass models to match list relations'
    }
  }
  return evaluation
}

/**
 * The record against the Version shown, or, without `asOf`, against the newest earlier one that
 * holds every value compared. `earlier` is newest first.
 */
export async function evaluateRecord(
  shown: IndexerRow,
  earlier: readonly IndexerRow[],
  viewOf: (version: IndexerRow) => Promise<View>,
  env: Env,
): Promise<Evaluation> {
  const current = await evaluate(await viewOf(shown), env)
  const failed = current.items.filter((item) => item.status === 'failed')
  if (env.reads.asOf !== undefined || failed.length === 0) return current
  const compared = current.items.filter((item) => item.uid && item.status !== 'omitted').map((item) => item.key)

  let unsure: string | undefined
  for (const version of earlier) {
    let tried: Evaluation
    try {
      tried = await evaluate(await viewOf(version), env)
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error
      unsure = error.message
      continue
    }
    if (tried.items.some((item) => item.status === 'failed')) continue
    const held = compared.map((key) => tried.items.find((item) => item.key === key))
    // Encrypted content has nothing to compare in any Version, so it doesn't rule one out.
    const holds = (item: VerifyItem | undefined) => item !== undefined && (item.status === 'passed' || tried.exempt.has(item))
    if (held.every(holds) && held.some((item) => item!.status === 'passed')) {
      tried.shown.push({ row: version, key: 'earlier Version' })
      return tried
    }
    const unread = held.some((item) => item?.status === 'not_checked' && !tried.exempt.has(item))
    if (unread && held.every((item) => item?.status === 'passed' || item?.status === 'not_checked')) {
      unsure = 'a value couldn\'t be read'
    }
  }
  // A failed request must not turn an earlier value into a changed one.
  if (unsure) {
    for (const item of failed) {
      item.status = 'not_checked'
      item.detail = `an earlier Version may hold this value: ${unsure}`
    }
  }
  return current
}
