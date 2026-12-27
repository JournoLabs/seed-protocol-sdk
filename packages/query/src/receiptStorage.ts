/**
 * SHA-256 of stored bodies, for the `storage` entries of receipts: the `Content-SHA-256` tag when
 * the upload carries one, else the bytes a read gateway serves.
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
import { BODY_READ_CONCURRENCY, runWithConcurrency } from './hydrateArweaveRichText.js'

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
  // A string with no whitespace that has a scheme or starts with a slash is an address; prose such
  // as "Note: …" is a body.
  if (!/\s/.test(text) && (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith('/'))) return { kind: 'address' }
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
