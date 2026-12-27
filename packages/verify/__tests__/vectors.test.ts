import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import type { IndexerRow } from '../src/eas/indexer.js'
import { verifyReceipt } from '../src/verifyReceipt.js'
import { fakeNetwork, type Item } from './fixtures/network.js'

type Vector = {
  receipt: Parameters<typeof verifyReceipt>[0]
  eas: IndexerRow[]
  gateway: {
    txId: string
    header: {
      signatureType: number
      signature: string
      owner: string
      target: string
      anchor: string
      tags: { name: string; value: string }[]
    }
    bodyBase64: string
  }[]
  /** Services that don't answer. */
  unreachable?: ('indexer' | 'gateways')[]
  expected: unknown
}

const folder = new URL('./vectors/', import.meta.url)
const names = readdirSync(folder).filter((name) => name.endsWith('.json')).sort()
const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'base64url'))

const item = ({ txId, header, bodyBase64 }: Vector['gateway'][number]): Item => ({
  txId,
  header: {
    signatureType: header.signatureType,
    signature: bytes(header.signature),
    owner: bytes(header.owner),
    target: bytes(header.target),
    anchor: bytes(header.anchor),
    tags: header.tags,
  },
  body: new Uint8Array(Buffer.from(bodyBase64, 'base64')),
})

const withoutDetail = (result: unknown): unknown =>
  JSON.parse(JSON.stringify(result, (key, value) => (key === 'detail' ? undefined : value)))

describe('receipt test vectors', () => {
  it('has a vector for each case, each listed in SPEC.md', () => {
    expect(names).toEqual([
      'body-hash-mismatch.json',
      'eas-name-mismatch.json',
      'foreign-attester.json',
      'gateway-down.json',
      'indexer-down.json',
      'passed.json',
      'related.json',
      'superseded-after-as-of.json',
      'superseded-before-as-of.json',
      'unknown-chain.json',
      'wrong-storage-pointer.json',
    ])
    const spec = readFileSync(new URL('../SPEC.md', import.meta.url), 'utf8')
    for (const name of names) expect(spec).toContain(`\`${name}\``)
  })

  it('keeps values failed when the storage seed cannot be read', async () => {
    const vector = JSON.parse(readFileSync(new URL('eas-name-mismatch.json', folder), 'utf8')) as Vector
    const { storageSeedUid } = vector.receipt.storage[0]!
    const { fetch } = fakeNetwork(vector.eas, vector.gateway.map(item), {
      easDown: (uids) => uids.includes(storageSeedUid),
    })
    const result = await verifyReceipt(vector.receipt, { fetch })
    expect(result.values.status).toBe('failed')
    expect(result.storage.status).toBe('not_checked')
    expect(result.attestations.status).toBe('passed')
    expect(result.currency.status).toBe('not_checked')
  })

  it.each(names)('%s', async (name) => {
    const vector = JSON.parse(readFileSync(new URL(name, folder), 'utf8')) as Vector
    const { fetch } = fakeNetwork(vector.eas, vector.gateway.map(item), {
      gatewaysDown: vector.unreachable?.includes('gateways'),
      easDown: () => vector.unreachable?.includes('indexer') === true,
    })
    expect(withoutDetail(await verifyReceipt(vector.receipt, { fetch }))).toEqual(vector.expected)
  })
})
