import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { GetSeedResult } from '../types.js'

/**
 * Generate an ETag from a string value (SHA-256, first 16 hex chars, quoted).
 */
export function generateETag(value: string): string {
  const hash = bytesToHex(sha256(utf8ToBytes(value)))
  return `"${hash.substring(0, 16)}"`
}

/**
 * Generate an ETag for a collection working set from its records' ETags (in order), so it
 * changes whenever a record's content does.
 */
export function generateCollectionETag(
  schemaName: string,
  optionsKey: string,
  itemETags: string[],
): string {
  return generateETag(`${schemaName}-${optionsKey}-${itemETags.join(',')}`)
}

/**
 * Generate an ETag for a single record from its content (a patch publish changes properties
 * without a new versionUid, so ids alone don't identify the content). `readAt` isn't content:
 * a refetch that reads the same attestations keeps the ETag.
 */
export function generateItemETag(record: GetSeedResult, optionsKey: string): string {
  const { readAt, ...content } = record
  return generateETag(`${optionsKey}-${stableStringify(content, readAt)}`)
}

/**
 * JSON with object keys sorted: property order follows attestation order, which differs between
 * a seed assembled alone and in a batch, and must not change the ETag. Leaves out the record's
 * `readAt` where assembly copied it onto a nested seed (an object with `SeedUid`); any other
 * `readAt` is a schema's own field.
 */
function stableStringify(value: unknown, readAt: number | undefined): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>)
            .filter(([k, x]) => !(k === 'readAt' && x === readAt && 'SeedUid' in v))
            .sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  )
}
