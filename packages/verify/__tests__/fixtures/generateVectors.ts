// Writes `__tests__/vectors/*.json`. Run from packages/verify with
// `bun __tests__/fixtures/generateVectors.ts`, then read the diff: `expected` is whatever
// `verifyReceipt` answers now, so a changed line is a changed behaviour.
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import type { IndexerRow } from '../../src/eas/indexer.js'
import type { SeedReceipt } from '../../src/receipt.js'
import { verifyReceipt } from '../../src/verifyReceipt.js'
import { dataItem, utf8 } from './dataItem.js'
import { OTHER, propertyRow, seedRow, versionRow, ZERO_UID } from './eas.js'
import { fakeNetwork, type Item } from './network.js'

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')
const sha256 = (bytes: Uint8Array, encoding: 'hex' | 'base64url') => createHash('sha256').update(bytes).digest(encoding)

const content = (text: string): Item => {
  const body = utf8(text)
  return dataItem(body, {
    tags: [
      { name: 'Content-SHA-256', value: sha256(body, 'base64url') },
      { name: 'Content-Type', value: 'text/html' },
    ],
  })
}

const post = content('<p>A post</p>')

const storageSeed = (item: Item, bump: number) => {
  const seed = seedRow({ definition: 'bytes32 html', time: 100, bump })
  const version = versionRow(seed, { time: 110 })
  const property = propertyRow(version, {
    definition: 'string storage_transaction_id',
    values: [item.txId],
    time: 120,
  })
  return { seed, property, rows: [seed, version, property] }
}
const html = storageSeed(post, 0)

const authorSeed = seedRow({ definition: 'bytes32 identity', time: 100, values: [ZERO_UID] })
const authorVersion = versionRow(authorSeed, { time: 110 })
const authorName = propertyRow(authorVersion, { definition: 'string name', values: ['Ada'], time: 120 })

const seed = seedRow({ time: 100 })
const version = versionRow(seed, { time: 110 })
const title = propertyRow(version, { time: 120, values: ['Hello'] })
const body = propertyRow(version, { definition: 'bytes32 html', values: [html.seed.id], time: 120 })
const rows = [seed, version, title, body, ...html.rows]

const receipt: SeedReceipt = {
  v: 1,
  chainId: 11155420,
  seedUid: seed.id,
  versionUid: version.id,
  asOf: 1000,
  properties: [{ key: 'title', easName: 'title', uid: title.id }],
  storage: [
    {
      key: 'html',
      uid: html.property.id,
      storageSeedUid: html.seed.id,
      txId: post.txId,
      sha256: sha256(post.body, 'hex'),
    },
  ],
  related: [],
}

const gatewayItem = ({ txId, header, body: bytes }: Item) => ({
  txId,
  header: {
    signatureType: header.signatureType,
    signature: b64(header.signature),
    owner: b64(header.owner),
    target: b64(header.target),
    anchor: b64(header.anchor),
    tags: header.tags,
  },
  bodyBase64: Buffer.from(bytes).toString('base64'),
})

async function write(
  name: string,
  subject: SeedReceipt,
  eas: IndexerRow[] = rows,
  unreachable?: ('indexer' | 'gateways')[],
) {
  const network = fakeNetwork(eas, [post], {
    gatewaysDown: unreachable?.includes('gateways'),
    easDown: () => unreachable?.includes('indexer') === true,
  })
  const result = await verifyReceipt(subject, { fetch: network.fetch })
  const expected: unknown = JSON.parse(JSON.stringify(result, (key, value) => (key === 'detail' ? undefined : value)))
  const vector = { receipt: subject, eas, gateway: [gatewayItem(post)], unreachable, expected }
  writeFileSync(new URL(`../vectors/${name}.json`, import.meta.url), `${JSON.stringify(vector, null, 2)}\n`)
  const { attestations, values, storage, currency, revocation } = result
  const statuses = [attestations, values, storage, currency, revocation].map((check) => check.status)
  console.log(name, statuses.join(' '))
}

const newer = propertyRow(version, { time: 500, values: ['Newer'] })
const foreign = propertyRow(version, { time: 130, values: ['Forged'], attester: OTHER })
const author = propertyRow(version, { definition: 'bytes32 author', values: [authorSeed.id], time: 120 })
// A storage seed the Version doesn't point at.
const unrelated = storageSeed(post, 1)

await write('passed', receipt)
await write('superseded-before-as-of', receipt, [...rows, newer])
await write('superseded-after-as-of', { ...receipt, asOf: 400 }, [...rows, newer])
await write('eas-name-mismatch', { ...receipt, properties: [{ key: 'title', easName: 'subtitle', uid: title.id }] })
await write(
  'foreign-attester',
  { ...receipt, properties: [{ key: 'title', easName: 'title', uid: foreign.id }] },
  [...rows, foreign],
)
await write('unknown-chain', { ...receipt, chainId: 999 })
await write('body-hash-mismatch', { ...receipt, storage: [{ ...receipt.storage[0]!, sha256: '0'.repeat(64) }] })
await write(
  'related',
  { ...receipt, related: [{ key: 'author', seedUid: authorSeed.id, versionUid: authorVersion.id, asOf: 1000 }] },
  [...rows, author, authorSeed, authorVersion, authorName],
)
await write('gateway-down', receipt, rows, ['gateways'])
await write('indexer-down', receipt, rows, ['indexer'])
await write(
  'wrong-storage-pointer',
  { ...receipt, storage: [{ ...receipt.storage[0]!, storageSeedUid: unrelated.seed.id, uid: unrelated.property.id }] },
  [...rows, ...unrelated.rows],
)
