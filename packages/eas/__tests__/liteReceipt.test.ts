import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  parseReceipt,
  ReceiptError,
  SEED_RECEIPT_TYPE,
  seedReceiptJson,
  seedReceiptScript,
  storageTransactionIdOf,
  type SeedReceipt,
} from '../src/lite/index.js'

const receipt: SeedReceipt = JSON.parse(
  readFileSync(new URL('../../verify/__tests__/vectors/related.json', import.meta.url), 'utf8'),
).receipt

const id43 = 'HANMjly-VJS8FTucq1nFWV4NAM735lzQ_wpcPXLTYCI'

const written = (value: unknown) => JSON.parse(seedReceiptJson(value as SeedReceipt))

describe('seedReceiptJson', () => {
  it('writes a receipt that parses back to itself', () => {
    expect(parseReceipt(written(receipt))).toEqual(receipt)
  })

  it('writes no character that could end or open markup, and keeps the key', () => {
    const key = 'a</script><!--b>&\u2028\u2029'
    const hostile = { ...receipt, properties: [{ ...receipt.properties[0]!, key }] }
    const json = seedReceiptJson(hostile)

    expect(json).not.toMatch(/[<>&\u2028\u2029]/)
    expect(parseReceipt(JSON.parse(json)).properties[0]!.key).toBe(key)

    const script = seedReceiptScript(hostile)
    expect(script).toBe(`<script type="${SEED_RECEIPT_TYPE}">${json}</script>`)
    expect(script.match(/<\/script>/g)).toHaveLength(1)
    expect(script.endsWith('</script>')).toBe(true)
  })

  it('lowercases every uid and sha256', () => {
    const upper = (value: string) => value.toUpperCase()
    const [property] = receipt.properties
    const [stored] = receipt.storage
    const [related] = receipt.related
    const shouted: SeedReceipt = {
      ...receipt,
      seedUid: upper(receipt.seedUid),
      versionUid: upper(receipt.versionUid),
      properties: [{ ...property!, uid: upper(property!.uid) }],
      storage: [
        { ...stored!, uid: upper(stored!.uid), storageSeedUid: upper(stored!.storageSeedUid), sha256: upper(stored!.sha256) },
      ],
      related: [{ ...related!, seedUid: upper(related!.seedUid), versionUid: upper(related!.versionUid) }],
    }

    // Keys and transaction ids are case-sensitive and stay as given.
    expect(written(shouted)).toEqual(receipt)
  })

  it('throws a ReceiptError naming the field that is wrong', () => {
    const bad = { ...receipt, storage: [{ ...receipt.storage[0]!, txId: id43.slice(1) }] }
    expect(() => seedReceiptJson(bad)).toThrow(ReceiptError)
    expect(() => seedReceiptJson(bad)).toThrow('storage[0].txId')
    expect(() => seedReceiptJson({ ...receipt, properties: undefined } as never)).toThrow(ReceiptError)
  })

  it.each([null, undefined, 'receipt', 1])('throws a ReceiptError, not a TypeError, for %s', (value) => {
    expect(() => seedReceiptJson(value as never)).toThrow(ReceiptError)
  })

  it('writes fields in the order of the spec and drops the others', () => {
    const reversed = (value: object) => Object.fromEntries(Object.entries(value).reverse())
    const shuffled = (entries: object[]) => entries.map((entry) => ({ extra: 1, ...reversed(entry) }))
    const json = written({
      extra: 1,
      ...reversed(receipt),
      properties: shuffled(receipt.properties),
      storage: shuffled(receipt.storage),
      related: shuffled(receipt.related),
    })

    expect(Object.keys(json)).toEqual([
      'v',
      'chainId',
      'seedUid',
      'versionUid',
      'asOf',
      'properties',
      'storage',
      'related',
    ])
    // Each list has an entry in the vector, so none of these is checked against nothing.
    expect(Object.keys(json.properties[0])).toEqual(['key', 'easName', 'uid'])
    expect(Object.keys(json.storage[0])).toEqual(['key', 'uid', 'storageSeedUid', 'txId', 'sha256'])
    expect(Object.keys(json.related[0])).toEqual(['key', 'seedUid', 'versionUid', 'asOf'])
  })
})

describe('storageTransactionIdOf', () => {
  const hex = `0x${Buffer.from(id43, 'base64url').toString('hex')}`

  it('reads a string id as it is and a bytes32 as base64url of its bytes', () => {
    expect(storageTransactionIdOf('string', id43)).toBe(id43)
    expect(storageTransactionIdOf('bytes32', hex)).toBe(id43)
  })

  it('reads no id from a small number or a malformed value', () => {
    expect(storageTransactionIdOf('bytes32', `0x${'0'.repeat(62)}20`)).toBeUndefined()
    expect(storageTransactionIdOf('bytes32', id43)).toBeUndefined()
    expect(storageTransactionIdOf('string', id43.slice(1))).toBeUndefined()
  })
})
