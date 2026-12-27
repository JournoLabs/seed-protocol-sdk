/** Arweave transaction ids are 43 characters of the URL-safe base64 alphabet. */
const ARWEAVE_TX_ID_RE = /^[a-z0-9_-]{43}$/i

/**
 * The Arweave transaction id in `raw`: the id itself, an id with a file extension, or the first one
 * in a URL or path. Undefined when there is none.
 */
export function extractArweaveTxId(raw: string | null | undefined): string | undefined {
  if (raw == null || raw === '') return undefined
  const t = String(raw).trim()
  if (ARWEAVE_TX_ID_RE.test(t)) return t
  const m = t.match(/^([a-z0-9_-]{43})(?:\.[^/]+)?$/i)
  if (m) return m[1]
  // Values may be full gateway URLs or paths; scan for an embedded tx id. It must be 43 characters
  // on its own, not the start of a longer run: the first 43 of a bytes32 value (`0x0000…0020`,
  // an EAS UID) are in the alphabet too.
  const embedded = t.match(/(?<![a-z0-9_-])[a-z0-9_-]{43}(?![a-z0-9_-])/gi)
  return embedded?.[0]
}
