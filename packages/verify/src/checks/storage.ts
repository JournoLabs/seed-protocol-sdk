/**
 * The walk from a relation to stored content: the storage seed's Version, its
 * `storage_transaction_id`, and the data item that id commits to.
 */
import { checkDataItem, type DataItemHeader } from '../arweave/dataItem.js'
import { type IndexerRow, type Io, ServiceError } from '../eas/indexer.js'
import { currentProperties, type SeedAt } from '../eas/seedAt.js'
import { normalizeArweaveLinks } from '../html/links.js'
import type { CheckStatus, VerifyCheck, VerifyItem } from '../types.js'
import { type Ledger, lower, worstStatus } from './attestations.js'
import { arweaveUrl, isBareLink, namesContent, untrusted } from './urls.js'
import { type Field, fieldsOf, newestFirst, pickField } from './values.js'

/** What the walk reads; each call is cached for one `verifySeed`. */
export type Reads = {
  asOf: number | undefined
  gateways: readonly string[]
  /** Gateways and the app's own link bases. */
  bases: readonly string[]
  header: (gateway: string, txId: string) => Promise<DataItemHeader | null>
  body: (gateway: string, txId: string) => Promise<Uint8Array>
  io: Io
  seed: (uid: string) => Promise<SeedAt | undefined>
  properties: (version: IndexerRow) => Promise<IndexerRow[]>
}

const TX_ID = '[A-Za-z0-9_-]{43}'
const BYTES32 = /^0x[0-9a-fA-F]{64}$/
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
export const STORAGE_MODELS = new Set(['html', 'image', 'file'])
export const STORAGE_PROPERTY = 'storage_transaction_id'

/** The transaction id a `storage_transaction_id` attestation holds; undefined when none can be read. */
export function transactionIdOf(field: Field): string | undefined {
  const value = field.record?.value
  if (typeof value !== 'string') return undefined
  if (field.type !== 'bytes32') return new RegExp(`^${TX_ID}$`).test(value) ? value : undefined
  // The legacy schema holds the id's 32 bytes. Some items hold a small number there instead.
  if (!BYTES32.test(value) || BigInt(value) < 2n ** 32n) return undefined
  const bits = `${BigInt(value).toString(2).padStart(256, '0')}00`
  return bits.match(/.{6}/g)!.map((six) => BASE64URL[Number.parseInt(six, 2)]).join('')
}

type Stored = { header: DataItemHeader; bytes: Uint8Array }

/**
 * The bytes `txId` commits to, checked against its id: `shown` when it is those bytes, else what a
 * gateway serves. A string is why they couldn't be had; a gateway can't make this fail.
 */
export async function readStored(
  txId: string,
  shown: Uint8Array | undefined,
  { gateways, header: readHeader, body }: Reads,
): Promise<Stored | string> {
  const unindexed: string[] = []
  const problems: string[] = []
  let unsupported: string | undefined
  let wrongBytes = false
  for (const gateway of gateways) {
    try {
      const header = await readHeader(gateway, txId)
      if (!header) {
        unindexed.push(gateway)
        continue
      }
      if (shown && (await checkDataItem(txId, header, shown)).ok === true) return { header, bytes: shown }
      const bytes = await body(gateway, txId)
      const checked = await checkDataItem(txId, header, bytes)
      if (checked.ok === true) return { header, bytes }
      if (checked.ok === 'unsupported') unsupported = checked.reason
      else wrongBytes = true
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error
      problems.push(error.message)
    }
  }
  if (unsupported) return unsupported
  if (wrongBytes) return `gateway served bytes that don't match the transaction id (${gateways.join(', ')})`
  if (unindexed.length > 0) return `${txId} is not indexed by ${unindexed.join(', ')}`
  return `couldn't read ${txId} from ${gateways.join(', ')}: ${problems.join('; ')}`
}

const equalBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i])

/** Throws on bytes that aren't UTF-8, so two different bodies can't decode to one text. */
const strictText = (bytes: Uint8Array): string | undefined => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

function sameBody(shown: string | Uint8Array, stored: Uint8Array, html: boolean, bases: readonly string[]): boolean {
  if (typeof shown !== 'string') {
    if (equalBytes(shown, stored)) return true
  } else if (shown === new TextDecoder().decode(stored) || equalBytes(new TextEncoder().encode(shown), stored)) {
    // Decoded as query hydrates it, or byte for byte.
    return true
  }
  if (!html) return false
  const text = typeof shown === 'string' ? shown : strictText(shown)
  const original = strictText(stored)
  if (text === undefined || original === undefined) return false
  return (
    normalizeArweaveLinks(original, { side: 'stored', bases }) === normalizeArweaveLinks(text, { side: 'shown', bases })
  )
}

/** The detail of a body that is encrypted, so its shown text isn't compared. */
export const ENCRYPTED_DETAIL = 'encrypted; the stored envelope was checked'

/** What a storage item's detail ends with when the item passed and is an encrypted envelope. */
export const HOLDS_ENCRYPTED = '; encrypted content'

/** `encrypted`: the envelope was checked and there is nothing to compare the shown text with. */
export type LinkValue = CheckStatus | 'encrypted'

export type Link = {
  value: LinkValue
  detail?: string
  storage?: VerifyItem
  /** Attestations the shown content rests on. */
  rows: IndexerRow[]
  /** The storage seed Version the content was matched on, and the one current now. */
  version?: { used: string; current: string | undefined }
  /** Set when the item alone was checked and it is an encrypted envelope. */
  envelope?: boolean
  /** Whether the storage seed has something newer than what was checked. */
  changed: boolean
  /** Why it couldn't be said whether it has. */
  unknown?: string
}

export type LinkRequest = {
  uid: string
  /** What the record holds for this reference; undefined when it is a nested object. */
  shown: string | undefined
  body: string | Uint8Array | undefined
  attester: string
  key: string
}

/** The Version of a seed at `time`: the newest live one, else the newest of those revoked by then. */
export function versionAt(versions: readonly IndexerRow[], time: number): IndexerRow | undefined {
  const made = versions.filter((version) => version.timeCreated <= time)
  return made.filter((v) => !(v.revoked && v.revocationTime <= time)).at(-1) ?? made.at(-1)
}

/** The name in a Seed's schema, `bytes32 <name>` (ADR 0008). */
export const modelOf = (seed: IndexerRow): string => seed.schemaDefinition.replace(/^bytes32 /, '')

export type Candidate = { field: Field; version: IndexerRow; txId: string }

/** The attested transaction ids on a Version, newest first. */
export const candidatesOn = (version: IndexerRow, rows: readonly IndexerRow[]): Candidate[] =>
  fieldsOf(rows)
    .filter((field) => field.name === STORAGE_PROPERTY)
    .sort(newestFirst)
    .flatMap((field) => {
      const txId = transactionIdOf(field)
      return txId ? [{ field, version, txId }] : []
    })

/** The current id a record holds: the one `pickField` takes among those that can be read. */
export function currentCandidate(version: IndexerRow, current: readonly Field[]): Candidate | undefined {
  const readable = current.filter((field) => field.name === STORAGE_PROPERTY && transactionIdOf(field))
  const field = pickField(readable)
  return field && { field, version, txId: transactionIdOf(field)! }
}

/**
 * Follows the reference `uid`. A seed with no stored content is compared by uid alone; a storage
 * seed also has its content checked, and compared with the body or URL the record holds.
 */
export async function walkLink(request: LinkRequest, ledger: Ledger, reads: Reads): Promise<Link> {
  const { uid, shown, body, attester, key } = request
  const isUid = shown === undefined || lower(shown) === lower(uid)
  // Another uid is another reference, whatever body goes with it.
  if (!isUid && BYTES32.test(shown)) {
    return { value: 'failed', detail: `differs from the attested ${uid}`, rows: [], changed: false }
  }
  const content = body ?? (isUid ? undefined : shown)
  const unchecked = (detail: string, stored = true): Link => ({
    value: content === undefined ? 'passed' : 'not_checked',
    detail,
    storage: stored ? { key, status: 'not_checked', detail } : undefined,
    rows: [],
    changed: false,
  })

  try {
    const found = await reads.seed(uid)
    if (!found) return unchecked(`the EAS indexer has no seed ${uid}`, content !== undefined)
    const time = reads.asOf ?? Number.POSITIVE_INFINITY
    const version = versionAt(found.versions, time)
    if (!version) return unchecked(`the EAS indexer has no Version of ${uid} by asOf`, content !== undefined)
    const rows = await reads.properties(version)
    const current = currentProperties(rows, time)
    const isStorage =
      STORAGE_MODELS.has(modelOf(found.seed)) || fieldsOf(current).some((field) => field.name === STORAGE_PROPERTY)
    if (!isStorage) {
      if (content === undefined) return { value: 'passed', rows: [], changed: false }
      return { value: 'failed', detail: `${uid} holds no stored content`, rows: [], changed: false }
    }
    if (lower(found.seed.attester) !== lower(attester)) {
      return unchecked(`the storage seed ${uid} is attested by ${found.seed.attester}, not by ${attester}`)
    }
    ledger.add(found.seed, `${key} storage seed`)
    for (const v of found.versions) ledger.add(v, `${key} storage Version`)
    for (const row of rows) ledger.add(row, `${key} storage property`)

    const head = currentCandidate(version, fieldsOf(current))
    const latest = found.versions.filter((v) => !v.revoked).at(-1)
    const latestRows = latest ? await reads.properties(latest) : []
    const newest =
      latest && currentCandidate(latest, fieldsOf(currentProperties(latestRows, Number.POSITIVE_INFINITY)))
    for (const row of latestRows) ledger.add(row, `${key} storage property`)

    // Without `asOf`, the record may have been read when an earlier id was current.
    const earlier: Candidate[] = []
    if (reads.asOf === undefined && content !== undefined) {
      for (const v of [...found.versions].reverse()) {
        earlier.push(...candidatesOn(v, await reads.properties(v)).filter((c) => c.field.row.id !== head?.field.row.id))
      }
    }
    const candidates = head ? [head, ...earlier] : earlier
    if (candidates.length === 0) {
      const url = typeof content === 'string' ? arweaveUrl(content, reads.bases) : undefined
      const link = unchecked('no recoverable transaction id')
      if (url && !url.trusted) Object.assign(link, { value: 'failed', detail: untrusted(url) })
      // Nor a URL beside a given body that names no stored content at all.
      const beside = body !== undefined && !isUid ? arweaveUrl(shown, reads.bases) : undefined
      if (body !== undefined && !isUid && isBareLink(shown) && !beside?.trusted) {
        const detail = beside ? untrusted(beside) : 'is a link that names no stored content'
        Object.assign(link, { value: 'failed', detail })
      }
      return { ...link, rows: [found.seed, version] }
    }

    let first: Link | undefined
    for (const candidate of candidates) {
      const link = await checkContent(found.seed, candidate, content, ledger, reads, key)
      // An envelope that isn't the current one can't vouch for the text shown.
      if (candidate !== head && link.value === 'encrypted') link.value = 'failed'
      // A body given for the key doesn't excuse a URL the record holds beside it.
      const problem =
        body !== undefined && !isUid ? recordUrlProblem(shown, body, candidate, reads.bases) : undefined
      if (problem) Object.assign(link, { value: 'failed', detail: problem })
      link.rows.unshift(found.seed, candidate.version, candidate.field.row)
      if (content !== undefined) link.version = { used: candidate.version.id, current: version.id }
      link.changed =
        candidate !== head ||
        (newest !== undefined && newest.txId !== candidate.txId) ||
        (latest !== undefined && latest.id !== candidate.version.id && latest.timeCreated >= candidate.version.timeCreated) ||
        rows.some((row) => !row.revoked && row.timeCreated > time && fieldsOf([row])[0]?.name === STORAGE_PROPERTY)
      if (link.value !== 'failed') return link
      first ??= link
    }
    return first!
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error
    return { ...unchecked(error.message), unknown: error.message }
  }
}

/**
 * Why the record value `held` can't stand beside the body `given` for the same key: it is a link,
 * and not a trusted one to what `candidate` names. A value that isn't a link is left to the body.
 */
export function recordUrlProblem(
  held: string,
  given: string | Uint8Array,
  { field, txId }: Candidate,
  bases: readonly string[],
): string | undefined {
  // The same text as the body is checked as the body.
  if (held === (typeof given === 'string' ? given : new TextDecoder().decode(given))) return undefined
  const url = arweaveUrl(held, bases)
  if (url) {
    if (!url.trusted) return untrusted(url)
    return namesContent(url, txId, field.record?.value) ? undefined : `names ${url.target}, not ${txId}`
  }
  return isBareLink(held) ? `is a link that doesn't name ${txId}` : undefined
}

/** `content` against the data item `candidate` names; undefined content checks the item alone. */
export async function checkContent(
  seed: IndexerRow,
  { field, version, txId }: Candidate,
  content: string | Uint8Array | undefined,
  ledger: Ledger,
  reads: Reads,
  key: string,
): Promise<Link> {
  const uid = field.row.id
  const model = modelOf(seed)
  const problem = [seed, version, field.row].map((row) => ledger.problem(row)).find(Boolean)
  if (problem) {
    return {
      value: content === undefined ? 'passed' : 'not_checked',
      detail: problem,
      storage: { key, uid, status: 'not_checked', detail: problem },
      rows: [],
      changed: false,
    }
  }
  const url = typeof content === 'string' ? arweaveUrl(content, reads.bases) : undefined
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
  const stored = await readStored(txId, url ? undefined : bytes, reads)
  const storage: VerifyItem =
    typeof stored === 'string'
      ? { key, uid, status: 'not_checked', detail: stored }
      : { key, uid, status: 'passed', detail: `the stored bytes are the ones ${txId} commits to` }
  const link = (value: LinkValue, detail?: string): Link => ({ value, detail, storage, rows: [], changed: false })

  const encrypted = typeof stored !== 'string' && stored.header.tags.some((tag) => tag.name === 'Seed-Encryption')
  if (content === undefined) return { ...link('passed'), envelope: encrypted }
  // A link names the content by its id, or by the attested word of a legacy item.
  const raw = field.record?.value
  const names = url && namesContent(url, txId, raw)
  if (url?.trusted && names) return link('passed')
  if (typeof stored === 'string') {
    if (!url) return link('not_checked', stored)
    return link('failed', url.trusted ? `names ${url.target}, not ${txId}` : untrusted(url))
  }
  const tags = stored.header.tags
  const html = model === 'html' || tags.some((t) => t.name === 'Content-Type' && t.value.startsWith('text/html'))
  // Also a body whose text is itself a link.
  if (sameBody(content, stored.bytes, html, reads.bases)) return link('passed')
  if (url) return link('failed', url.trusted ? `names ${url.target}, not ${txId}` : untrusted(url))
  // A link isn't decrypted text.
  if (typeof content === 'string' && isBareLink(content)) return link('failed', `is a link that doesn't name ${txId}`)
  if (encrypted) {
    return link('encrypted', ENCRYPTED_DETAIL)
  }
  return link('failed', `differs from the content of ${txId}`)
}

export function storageCheck(items: VerifyItem[]): VerifyCheck {
  const status = worstStatus(items.map((item) => item.status))
  const named = items.filter((item) => item.status === status).map((item) => `${item.key}: ${item.detail}`)
  const detail =
    items.length === 0
      ? 'the record has no stored content to check'
      : status === 'passed'
        ? 'each stored body is the one its transaction id commits to'
        : named.join('; ')
  return { status, detail, items }
}
