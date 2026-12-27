/** The claims a page embeds about the content it shows. The format is SPEC.md. */

export type SeedReceipt = {
  v: 1
  chainId: number
  seedUid: string
  versionUid: string
  /** Unix seconds: when the content shown was read. */
  asOf: number
  /** The property attestations on the Version behind the values shown. */
  properties: { key: string; easName: string; uid: string }[]
  /** The stored bodies shown. `uid` is the `storage_transaction_id` attestation. */
  storage: { key: string; uid: string; storageSeedUid: string; txId: string; sha256: string }[]
  /** The related seeds shown. */
  related: { key: string; seedUid: string; versionUid: string; asOf: number }[]
}

/** A value that isn't a receipt. `path` names the field, and is empty when no one field is at fault. */
export class ReceiptError extends Error {
  readonly path: string

  constructor(path: string, problem: string, options?: ErrorOptions) {
    super(path ? `${path}: ${problem}` : problem, options)
    this.name = 'ReceiptError'
    this.path = path
  }
}

type Reader<T> = (value: unknown, path: string) => T

function check<T>(expected: string, is: (value: unknown) => boolean): Reader<T> {
  return (value, path) => {
    if (!is(value)) throw new ReceiptError(path, `expected ${expected}`)
    return value as T
  }
}

const matching = (expected: string, pattern: RegExp): Reader<string> =>
  check(expected, (value) => typeof value === 'string' && pattern.test(value))

const uid = matching('0x and 64 lowercase hex digits', /^0x[0-9a-f]{64}$/)
const sha256 = matching('64 lowercase hex digits', /^[0-9a-f]{64}$/)
const txId = matching('a 43-character base64url transaction id', /^[A-Za-z0-9_-]{43}$/)
const name = matching('a non-empty string', /./)
const seconds = check<number>('unix seconds', (value) => Number.isSafeInteger(value) && (value as number) >= 0)
const chain = check<number>('a chain id', (value) => Number.isSafeInteger(value) && (value as number) > 0)

/** An object holding `fields`; other fields are dropped. */
function object<T>(fields: { [K in keyof T]: Reader<T[K]> }): Reader<T> {
  return (value, path) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new ReceiptError(path, 'expected an object')
    }
    const entries = Object.entries(fields as Record<string, Reader<unknown>>).map(([field, read]) => [
      field,
      read((value as Record<string, unknown>)[field], path ? `${path}.${field}` : field),
    ])
    return Object.fromEntries(entries) as T
  }
}

function list<T>(read: Reader<T>): Reader<T[]> {
  return (value, path) => {
    if (!Array.isArray(value)) throw new ReceiptError(path, 'expected an array')
    return value.map((entry, i) => read(entry, `${path}[${i}]`))
  }
}

const receipt = object<SeedReceipt>({
  v: check<1>('1', (value) => value === 1),
  chainId: chain,
  seedUid: uid,
  versionUid: uid,
  asOf: seconds,
  properties: list(object<SeedReceipt['properties'][number]>({ key: name, easName: name, uid })),
  storage: list(
    object<SeedReceipt['storage'][number]>({ key: name, uid, storageSeedUid: uid, txId, sha256 }),
  ),
  related: list(object<SeedReceipt['related'][number]>({ key: name, seedUid: uid, versionUid: uid, asOf: seconds })),
})

/**
 * Reads a parsed JSON value as a receipt.
 * @throws ReceiptError naming the first field that is missing or wrongly encoded
 */
export const parseReceipt = (json: unknown): SeedReceipt => receipt(json, '')

const SELECTOR = 'script[type="application/seed-receipt+json"]'

/**
 * Every receipt block of a document, in document order, or the receipt one JSON string holds.
 * @throws ReceiptError naming the block (from 0) that isn't a receipt
 */
export function readReceipt(source: Document | string): SeedReceipt[] {
  const texts =
    typeof source === 'string'
      ? [source]
      : Array.from(source.querySelectorAll(SELECTOR), (block) => block.textContent ?? '')
  return texts.map((text, i) => {
    try {
      return parseReceipt(JSON.parse(text))
    } catch (error) {
      const path = error instanceof ReceiptError ? error.path : ''
      throw new ReceiptError(path, `receipt block ${i}: ${(error as Error).message}`, { cause: error })
    }
  })
}
