/**
 * The `storage` entries of receipts: which seeds hold a stored body, and the SHA-256 of each body,
 * from the `Content-SHA-256` tag when the upload carries one, else the bytes a read gateway serves.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  BaseArweaveClient,
  DefaultArweaveClient,
  getArweaveReadBaseUrls,
  getTransactionTagsByIds,
  parseArweaveTransactionLink,
} from '@seedprotocol/arweave'
import { storageTransactionIdOf, type SeedReceipt } from '@seedprotocol/eas/lite'
import { BODY_READ_CONCURRENCY, runWithConcurrency } from './hydrateArweaveRichText.js'
import { byHoldOrder, type SeedAttestations, type SeedPropertyAttestation } from './seedAttestations.js'

const TX_ID = /^[A-Za-z0-9_-]{43}$/
const RELATIVE_RAW = /^\/(?:raw\/)?([A-Za-z0-9_-]{43})(?:[/?#]|$)/

/**
 * What a string shown in place of a stored seed names. `link`: a transaction, by Arweave URL, bare
 * id or a relative `/raw/<id>`. `address`: some other URL, path or id, which names no transaction
 * we can match. `body`: text, taken as a body query hydrated. `empty`: nothing.
 */
export type ShownContent =
  | { kind: 'link'; txId: string }
  | { kind: 'address' }
  | { kind: 'body' }
  | { kind: 'empty' }

export function shownContent(value: string): ShownContent {
  const text = value.trim()
  if (!text) return { kind: 'empty' }
  if (TX_ID.test(text)) return { kind: 'link', txId: text }
  const relative = RELATIVE_RAW.exec(text)
  if (relative) return { kind: 'link', txId: relative[1]! }
  const linked = parseArweaveTransactionLink(text)?.transactionId
  if (linked) return { kind: 'link', txId: linked }
  // A string with no whitespace that has a scheme or starts with a slash is an address, and so is
  // one line starting `scheme://` (a URL with an unencoded space); prose such as "Note: …" is a body.
  if (!/\s/.test(text) && (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith('/'))) return { kind: 'address' }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) && !/[\r\n]/.test(text)) return { kind: 'address' }
  return { kind: 'body' }
}

const CONTENT_SHA256_TAG = 'Content-SHA-256'
const HEX_SHA256 = /^[0-9a-f]{64}$/i
const RAW_READ_TIMEOUT_MS = 15_000
const CACHE_LIMIT = 10_000

/**
 * `Content-SHA-256` tags by transaction id: a transaction's tags never change. Oldest first, for
 * eviction. Hashes of served bytes aren't kept, since a gateway can serve wrong or partial bytes.
 */
const cache = new Map<string, string>()

function remember(txId: string, sha: string): void {
  cache.set(txId, sha)
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
}

/**
 * The `Content-SHA-256` tag of each id that has a 64-hex one, from one batched GraphQL read.
 * Publish computes the tag over the bytes it uploads, after encryption, so an encrypted body's
 * tag is the hash of its envelope. A failed read gives no tags.
 */
async function taggedSha256s(txIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  let tags: Awaited<ReturnType<typeof getTransactionTagsByIds>>
  try {
    // A browser page reading through query alone has registered no Arweave client.
    const client = BaseArweaveClient.isConfigured() ? undefined : new DefaultArweaveClient().getArweaveClient()
    tags = await getTransactionTagsByIds(txIds, { client })
  } catch {
    return out
  }
  for (const [txId, list] of tags) {
    const value = list.find((tag) => tag.name === CONTENT_SHA256_TAG)?.value.trim()
    if (value && HEX_SHA256.test(value)) out.set(txId, value.toLowerCase())
  }
  return out
}

/** SHA-256 of the first non-empty body a read gateway serves with status 200, untransformed. */
async function servedSha256(txId: string): Promise<string | undefined> {
  for (const baseUrl of getArweaveReadBaseUrls()) {
    try {
      const response = await fetch(`${baseUrl.replace(/\/$/, '')}/raw/${encodeURIComponent(txId)}`, {
        credentials: 'omit',
        signal: AbortSignal.timeout(RAW_READ_TIMEOUT_MS),
      })
      if (response.status !== 200) continue
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.byteLength > 0) return bytesToHex(sha256(bytes))
    } catch {
      // Timed out or unreachable: the next gateway may serve it.
    }
  }
  return undefined
}

/**
 * Lowercase hex SHA-256 of each stored body, by transaction id. An id no gateway serves, by tag or
 * by body, is absent. Bodies are read at most {@link BODY_READ_CONCURRENCY} at a time.
 */
export async function storedBodySha256s(txIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const wanted: string[] = []
  for (const txId of new Set(txIds)) {
    const known = cache.get(txId)
    if (known) out.set(txId, known)
    else wanted.push(txId)
  }
  if (wanted.length === 0) return out

  const tagged = await taggedSha256s(wanted)
  const untagged: string[] = []
  for (const txId of wanted) {
    const sha = tagged.get(txId)
    if (!sha) {
      untagged.push(txId)
      continue
    }
    remember(txId, sha)
    out.set(txId, sha)
  }
  await runWithConcurrency(
    untagged.map((txId) => async () => {
      const sha = await servedSha256(txId)
      if (sha) out.set(txId, sha)
    }),
    BODY_READ_CONCURRENCY,
  )
  return out
}

// Storage seeds (SPEC.md "Stored content"): which seeds hold a body, and the storage entry naming it.

export const STORAGE_TX_ID = 'storage_transaction_id'
const STORAGE_SCHEMAS = new Set(['html', 'image', 'file'])
export const NO_TX_ID = 'no recoverable transaction id'
const otherAttesterReason = (attester: string | undefined) =>
  `the storage seed is attested by ${attester ?? 'an unknown attester'}, not by the Seed's attester`
const sameAddress = (a: string | undefined, b: string | undefined) =>
  (a ?? '').toLowerCase() === (b ?? '').toLowerCase()

/** A storage entry whose body hash is still to be read. */
export type PendingStorage = Omit<SeedReceipt['storage'][number], 'sha256'> & {
  /** The key the record shows it under, for `leftOut` when no gateway serves the body. */
  shownKey: string
}

/** A storage seed (SPEC.md "Stored content"): an Html, Image or File, or one with a current id. */
export function isStorageSeed(seed: SeedAttestations): boolean {
  return STORAGE_SCHEMAS.has(seed.record.schemaName) || seed.properties.some((p) => p.easName === STORAGE_TX_ID)
}

/**
 * A storage seed's `storage_transaction_id` and the id it holds. When both schemas are current, the
 * one with a readable id; among several, the first in {@link byHoldOrder} (SPEC.md "Stored content").
 */
export function storageIdOf(seed: SeedAttestations): { property: SeedPropertyAttestation; txId: string } | undefined {
  const readable = seed.properties
    .filter((p) => p.easName === STORAGE_TX_ID && typeof p.value === 'string')
    .map((property) => ({ property, txId: storageTransactionIdOf(property.easType, property.value as string) }))
    .filter((found): found is { property: SeedPropertyAttestation; txId: string } => found.txId !== undefined)
    .sort((a, b) => byHoldOrder(a.property, b.property))
  return readable[0]
}

/**
 * The storage entry for `seed`'s body under `key`, or why there is none. A storage seed made by
 * another attester than the receipt's Seed (`seedAttester`) holds no body for it (SPEC.md "Checks").
 */
export function storageEntryOf(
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
      uid: found.property.attestationUid.toLowerCase(),
      storageSeedUid: seed.record.seedUid.toLowerCase(),
      txId: found.txId,
      shownKey,
    },
  }
}

/** Html is the only stored content query hydrates into text. */
export const holdsTextBody = (seed: SeedAttestations) => seed.record.schemaName === 'html'
