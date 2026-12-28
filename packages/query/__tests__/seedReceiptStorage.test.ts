/**
 * Storage entries in receipts: the stored body behind an Html, Image or File, named by its
 * `storage_transaction_id` and hashed. Bodies and tags come from verify's fake gateway, attestations
 * from its rows; every receipt goes through `verifyReceipt`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Attestation } from '@seedprotocol/eas'
import { getArweaveReadBaseUrls } from '@seedprotocol/arweave'
import { decodeEasData, parseReceipt } from '@seedprotocol/eas/lite'
import { seedVerificationState, verifyReceipt } from '@seedprotocol/verify'

import type { IndexerRow } from '../../verify/src/eas/indexer'
import { OTHER, propertyRow, seedRow, versionRow } from '../../verify/__tests__/fixtures/eas'
import { dataItem, sha, utf8 } from '../../verify/__tests__/fixtures/dataItem'
import { fakeNetwork, type Item, type Outages } from '../../verify/__tests__/fixtures/network'

const fake = vi.hoisted(() => ({ attestations: [] as Attestation[] }))

vi.mock('../src/bootstrap.js', () => ({
  initializeQueryPlatform: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@seedprotocol/eas', async (importOriginal) => {
  const live = (rows: Attestation[], excludeRevoked = true) =>
    Promise.resolve(rows.filter((row) => !excludeRevoked || !row.revoked))
  return {
    ...(await importOriginal<typeof import('@seedprotocol/eas')>()),
    getSeedsByUidsFromEas: ({ uids, excludeRevoked }: { uids: string[]; excludeRevoked?: boolean }) =>
      live(fake.attestations.filter((a) => uids.includes(a.id) && a.schema), excludeRevoked),
    getItemVersionsFromEas: ({ seedUids, excludeRevoked }: { seedUids: string[]; excludeRevoked?: boolean }) =>
      live(fake.attestations.filter((a) => seedUids.includes(a.refUID) && !a.schema), excludeRevoked),
    getItemPropertiesFromEas: ({ versionUids, excludeRevoked }: { versionUids: string[]; excludeRevoked?: boolean }) =>
      live(fake.attestations.filter((a) => versionUids.includes(a.refUID)), excludeRevoked),
    setSchemaUidForSchemaDefinition: vi.fn(),
  }
})

import { getSeed, seedReceipt, seedReceipts, type SeedRecord } from '../src/index'
import { storedBodySha256s } from '../src/receiptStorage'

/** 2026-12-01T00:00:00Z, in unix seconds. */
const NOW = 1_796_083_200
const T = NOW - 10_000

const hex = (bytes: Uint8Array) => Buffer.from(sha('sha256', bytes)).toString('hex')
const lower = (uid: string) => uid.toLowerCase()

/** An upload as publish makes it: `Content-SHA-256` is the hex SHA-256 of the bytes uploaded. */
const upload = (body: Uint8Array, extra: { name: string; value: string }[] = [], contentType = 'text/html') =>
  dataItem(body, {
    tags: [
      { name: 'Content-SHA-256', value: hex(body) },
      { name: 'Content-Type', value: contentType },
      ...extra,
    ],
  })

/** A storage seed holding `txId`, under `definition` (the legacy schema is `bytes32`). */
const storageSeed = (
  model: 'html' | 'image',
  value: string,
  time: number,
  definition = 'string storage_transaction_id',
  attester?: string,
) => {
  const by = attester ? { attester } : {}
  const seed = seedRow({ definition: `bytes32 ${model}`, time, ...by })
  const version = versionRow(seed, { time: time + 1, ...by })
  const id = propertyRow(version, { definition, values: [value], time: time + 2, ...by })
  return { seed, version, id, rows: [seed, version, id] }
}

/** An article with a title and one Html field. */
const article = (htmlSeed: IndexerRow, time: number) => {
  const seed = seedRow({ time })
  const version = versionRow(seed, { time: time + 1 })
  const title = propertyRow(version, { values: ['Hello'], time: time + 2 })
  const html = propertyRow(version, { definition: 'bytes32 html', values: [htmlSeed.id], time: time + 2 })
  return { seed, version, title, rows: [seed, version, title, html] }
}

/** The indexer's JSON for a decoded value: integers come as `{ type: 'BigNumber', hex }`. */
const indexed = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(indexed)
  if (typeof value !== 'bigint') return value
  return { type: 'BigNumber', hex: `0x${value.toString(16)}` }
}

/** A row as query's EAS reads return it: Seeds carry their model name. */
const toAttestation = (row: IndexerRow): Attestation => {
  const isSeed = /^0x0+$/.test(row.refUID)
  return {
    id: row.id,
    refUID: row.refUID,
    schemaId: row.schemaId,
    time: row.time,
    timeCreated: row.timeCreated,
    attester: row.attester,
    revoked: row.revoked,
    revocationTime: row.revocationTime,
    decodedDataJson: JSON.stringify(
      decodeEasData(row.schemaDefinition, row.data).map(({ name, type, value }) => ({
        name,
        type,
        value: { name, type, value: indexed(value) },
      })),
    ),
    ...(isSeed && { schema: { schemaNames: [{ name: row.schemaDefinition.split(' ')[1] }] } }),
  } as unknown as Attestation
}

let rows: IndexerRow[] = []
let network: ReturnType<typeof fakeNetwork>

/** Publishes `added` and serves `items` from every gateway. */
const serve = (added: IndexerRow[], items: Item[], outages: Outages = {}) => {
  rows = added
  fake.attestations = rows.map(toAttestation)
  network = fakeNetwork(rows, items, outages)
  vi.stubGlobal('fetch', network.fetch)
}

const read = async (uid: string, relations: 'uids' | 'expand' = 'uids', hydrateStorage = false) =>
  (await getSeed(uid, { relations, hydrateStorage, cache: false }))! as SeedRecord

const verify = async (receipt: Parameters<typeof verifyReceipt>[0]) => {
  const result = await verifyReceipt(parseReceipt(receipt), { fetch: network.fetch })
  return { result, state: seedVerificationState(result).state }
}

const leftOutOf = (result: Awaited<ReturnType<typeof seedReceipt>>) => ('leftOut' in result ? result.leftOut : null)

/** base64url id → the 32 bytes the legacy `bytes32 storage_transaction_id` holds. */
const bytes32Of = (txId: string) => `0x${Buffer.from(txId, 'base64url').toString('hex')}`

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW * 1000)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('storage entries', () => {
  it('names the Html body of an article the same way whether it is hydrated or not', async () => {
    const body = utf8('<p>Hydrated body one</p>')
    const item = upload(body)
    const html = storageSeed('html', item.txId, T)
    const post = article(html.seed, T + 10)
    serve([...html.rows, ...post.rows], [item])

    const expanded = await read(post.seed.id, 'expand', true)
    expect(expanded.data.html).toContain('Hydrated body one')
    const fromBody = await seedReceipt(expanded, { asOf: NOW })
    const fromUid = await seedReceipt(await read(post.seed.id), { asOf: NOW })

    const entry = { key: 'html', uid: lower(html.id.id), storageSeedUid: lower(html.seed.id), txId: item.txId, sha256: hex(body) }
    expect(fromBody.receipt!.storage).toEqual([entry])
    expect(fromUid.receipt!.storage).toEqual([entry])
    expect(fromBody.receipt!.properties).toEqual([{ key: 'title', easName: 'title', uid: lower(post.title.id) }])
    expect(leftOutOf(fromBody)).toEqual([])
    expect(leftOutOf(fromUid)).toEqual([])

    const { result, state } = await verify(fromBody.receipt!)
    expect(result.storage.status).toBe('passed')
    expect(result.values.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it('keys an Html seed read directly by storage_transaction_id and claims no such property', async () => {
    const body = utf8('<p>Read directly</p>')
    const item = upload(body)
    const html = storageSeed('html', item.txId, T)
    serve(html.rows, [item])

    const record = await read(html.seed.id)
    const result = await seedReceipt(record, { asOf: NOW })
    expect(result.receipt!.storage).toEqual([
      {
        key: 'storage_transaction_id',
        uid: lower(html.id.id),
        storageSeedUid: lower(html.seed.id),
        txId: item.txId,
        sha256: hex(body),
      },
    ])
    expect(result.receipt!.properties).toEqual([])
    expect(leftOutOf(result)).toEqual([])

    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.storage.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it('leaves out an Html seed showing another storage_transaction_id, with no entry for its body', async () => {
    const item = upload(utf8('<p>Own body</p>'))
    const html = storageSeed('html', item.txId, T)
    serve(html.rows, [item])

    const record = await read(html.seed.id)
    const data = Object.fromEntries(
      Object.entries(record.data).map(([key, value]) => [key, value === item.txId ? 'z'.repeat(43) : value]),
    )
    expect(data).not.toEqual(record.data)
    const result = await seedReceipt({ ...record, data }, { asOf: NOW })
    expect(result.receipt!.storage).toEqual([])
    expect(result.receipt!.properties).toEqual([])
    expect(leftOutOf(result)).toEqual([
      { key: 'storage_transaction_id', reason: 'differs from the attestation at asOf' },
    ])
  })

  it.each([
    ['answers 500', async () => new Response('not the body', { status: 500 })],
    ['answers 206', async () => new Response('part of', { status: 206 })],
    [
      'cannot be reached',
      async (): Promise<Response> => {
        throw new TypeError('fetch failed')
      },
    ],
  ])('hashes the body from the second read gateway when the first %s', async (label, firstAnswer) => {
    const body = utf8(`<p>Second gateway, first ${label}</p>`)
    const item = dataItem(body, { tags: [{ name: 'Content-Type', value: 'text/html' }] })
    const html = storageSeed('html', item.txId, T)
    const post = article(html.seed, T + 10)
    serve([...html.rows, ...post.rows], [item])
    const [first, second] = getArweaveReadBaseUrls().map((base) => base.replace(/\/$/, ''))
    const served = network.fetch
    const bodyReads: string[] = []
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (!url.endsWith(`/raw/${item.txId}`)) return served(input, init)
      bodyReads.push(url)
      return url.startsWith(`${first}/`) ? firstAnswer() : served(input, init)
    })

    const result = await seedReceipt(await read(post.seed.id), { asOf: NOW })
    expect(result.receipt!.storage).toEqual([expect.objectContaining({ txId: item.txId, sha256: hex(body) })])
    expect(bodyReads).toEqual([`${first}/raw/${item.txId}`, `${second}/raw/${item.txId}`])
  })

  it('keeps 10,000 tag hashes, dropping the oldest first', async () => {
    const ids = Array.from({ length: 10_001 }, (_, i) => `cached${i}`.padEnd(43, '_'))
    const sha = 'a'.repeat(64)
    // Only the tags query reads these, so they need no signature or body.
    serve([], ids.map((txId) => ({ txId, header: { tags: [{ name: 'Content-SHA-256', value: sha }] } }) as unknown as Item))
    expect((await storedBodySha256s(ids)).size).toBe(ids.length)

    network.tagRequests.length = 0
    for (const txId of [ids[1]!, ids.at(-1)!]) {
      expect(await storedBodySha256s([txId])).toEqual(new Map([[txId, sha]]))
    }
    expect(network.tagRequests).toEqual([])

    expect(await storedBodySha256s([ids[0]!])).toEqual(new Map([[ids[0]!, sha]]))
    expect(network.tagRequests).toEqual([[ids[0]]])
    // Filling the real limit sends 10,001 ids through the fake gateway's chunked tag queries: about
    // 1 s alone, past 5 s when the suite runs in parallel.
  }, 30_000)

  it('keys images shown in reverse by their attested position', async () => {
    const first = upload(utf8('png one'), [], 'image/png')
    const second = upload(utf8('png two'), [], 'image/png')
    const a = storageSeed('image', first.txId, T)
    const b = storageSeed('image', second.txId, T + 5)
    const seed = seedRow({ time: T + 10 })
    const version = versionRow(seed, { time: T + 11 })
    const images = propertyRow(version, { definition: 'bytes32[] image_ids', values: [[a.seed.id, b.seed.id]], time: T + 12 })
    serve([...a.rows, ...b.rows, seed, version, images], [first, second])

    const record = await read(seed.id, 'expand')
    const shown = record.data.images as unknown[]
    expect(shown).toHaveLength(2)
    const result = await seedReceipt({ ...record, data: { ...record.data, images: [...shown].reverse() } }, { asOf: NOW })
    expect(result.receipt!.storage).toEqual([
      { key: 'images[0]', uid: lower(a.id.id), storageSeedUid: lower(a.seed.id), txId: first.txId, sha256: hex(utf8('png one')) },
      { key: 'images[1]', uid: lower(b.id.id), storageSeedUid: lower(b.seed.id), txId: second.txId, sha256: hex(utf8('png two')) },
    ])
    expect(leftOutOf(result)).toEqual([])

    const { result: checked } = await verify(result.receipt!)
    expect(checked.storage.status).toBe('passed')
  })

  it('hashes the stored envelope of an encrypted body, not the text', async () => {
    const envelope = utf8('seed-private/v1\nciphertext that only an entitled reader opens')
    const item = upload(envelope, [{ name: 'Seed-Encryption', value: 'seed-private/v1' }], 'application/octet-stream')
    const html = storageSeed('html', item.txId, T)
    const post = article(html.seed, T + 10)
    serve([...html.rows, ...post.rows], [item])

    const result = await seedReceipt(await read(post.seed.id, 'expand', true), { asOf: NOW })
    expect(result.receipt!.storage).toEqual([expect.objectContaining({ key: 'html', txId: item.txId, sha256: hex(envelope) })])

    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.storage.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it('builds the entry for an Html field query could not hydrate, from the URL it kept', async () => {
    const body = utf8('<p>Unread</p>')
    const item = upload(body)
    const html = storageSeed('html', item.txId, T)
    const post = article(html.seed, T + 10)
    serve([...html.rows, ...post.rows], [item])

    const record = await read(post.seed.id)
    const unread = {
      ...record,
      data: { ...record.data, html: `https://arweave.net/raw/${item.txId}` },
      unreadStorage: ['html'],
    }
    const result = await seedReceipt(unread, { asOf: NOW })
    expect(result.receipt!.storage).toEqual([
      { key: 'html', uid: lower(html.id.id), storageSeedUid: lower(html.seed.id), txId: item.txId, sha256: hex(body) },
    ])

    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.storage.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it('leaves out an Html field whose URL names another transaction', async () => {
    const item = upload(utf8('<p>Attested</p>'))
    const html = storageSeed('html', item.txId, T)
    const post = article(html.seed, T + 10)
    serve([...html.rows, ...post.rows], [item])

    const record = await read(post.seed.id)
    const result = await seedReceipt(
      { ...record, data: { ...record.data, html: `https://arweave.net/raw/${'z'.repeat(43)}` } },
      { asOf: NOW },
    )
    expect(result.receipt!.storage).toEqual([])
    expect(leftOutOf(result)).toEqual([{ key: 'html', reason: 'shows other content than the attestation at asOf' }])

    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.values.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it('reads the id the legacy bytes32 schema holds, and leaves out a value that holds none', async () => {
    const body = utf8('<p>Legacy</p>')
    const item = upload(body)
    const legacy = storageSeed('html', bytes32Of(item.txId), T, 'bytes32 storage_transaction_id')
    const post = article(legacy.seed, T + 10)
    const small = storageSeed('html', `0x${'0'.repeat(62)}20`, T + 20, 'bytes32 storage_transaction_id')
    const other = article(small.seed, T + 30)
    serve([...legacy.rows, ...post.rows, ...small.rows, ...other.rows], [item])

    const [withId, withoutId] = await seedReceipts([await read(post.seed.id), await read(other.seed.id)], { asOf: NOW })
    expect(withId!.receipt!.storage).toEqual([
      { key: 'html', uid: lower(legacy.id.id), storageSeedUid: lower(legacy.seed.id), txId: item.txId, sha256: hex(body) },
    ])
    expect(withoutId!.receipt!.storage).toEqual([])
    expect(leftOutOf(withoutId!)).toEqual([{ key: 'html', reason: 'no recoverable transaction id' }])
    expect(withoutId!.receipt!.properties).toEqual([{ key: 'title', easName: 'title', uid: lower(other.title.id) }])

    const { result: checked, state } = await verify(withId!.receipt!)
    expect(checked.storage.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it.each(['winner first', 'winner last'])(
    'names the storage_transaction_id with the lesser time when both schemas tie on timeCreated, indexer order %s',
    async (order) => {
      const heldBody = utf8('<p>Held</p>')
      const otherBody = utf8('<p>Other</p>')
      const held = upload(heldBody)
      const other = upload(otherBody)
      const seed = seedRow({ definition: 'bytes32 html', time: T })
      const version = versionRow(seed, { time: T + 1 })
      const made = T + 5
      // The id with the lesser `time` has the greater uid, so uid order alone names the other body.
      const heldId = propertyRow(version, { definition: 'string storage_transaction_id', values: [held.txId], time: T + 2, timeCreated: made })
      let otherId = heldId
      for (let later = T + 3; lower(heldId.id) <= lower(otherId.id); later++) {
        otherId = propertyRow(version, {
          definition: 'bytes32 storage_transaction_id',
          values: [bytes32Of(other.txId)],
          time: later,
          timeCreated: made,
        })
      }
      const post = article(seed, T + 10)
      const ids = order === 'winner first' ? [heldId, otherId] : [otherId, heldId]
      serve([seed, version, ...ids, ...post.rows], [held, other])

      const entry = { uid: lower(heldId.id), storageSeedUid: lower(seed.id), txId: held.txId, sha256: hex(heldBody) }
      const [ofPost, ofSeed] = await seedReceipts([await read(post.seed.id), await read(seed.id)], { asOf: NOW })
      expect(ofPost!.receipt!.storage).toEqual([{ key: 'html', ...entry }])
      expect(ofSeed!.receipt!.storage).toEqual([{ key: 'storage_transaction_id', ...entry }])
      expect(leftOutOf(ofSeed!)).toEqual([])
      for (const result of [ofPost!, ofSeed!]) {
        const { result: checked, state } = await verify(result.receipt!)
        expect(checked.storage.status).toBe('passed')
        expect(state).toBe('verified')
      }
    },
  )

  it('hashes the body when the upload has no Content-SHA-256 tag', async () => {
    const body = utf8('<p>Untagged</p>')
    const item = dataItem(body, { tags: [{ name: 'Content-Type', value: 'text/html' }] })
    const html = storageSeed('html', item.txId, T)
    const post = article(html.seed, T + 10)
    serve([...html.rows, ...post.rows], [item])

    const result = await seedReceipt(await read(post.seed.id), { asOf: NOW })
    expect(result.receipt!.storage).toEqual([expect.objectContaining({ key: 'html', txId: item.txId, sha256: hex(body) })])
    expect(network.urls.some((url) => url.endsWith(`/raw/${item.txId}`))).toBe(true)

    const { result: checked } = await verify(result.receipt!)
    expect(checked.storage.status).toBe('passed')
  })

  it('leaves the body out when no gateway serves its tags or bytes, and keeps the properties', async () => {
    const item = upload(utf8('<p>Unreachable</p>'))
    const html = storageSeed('html', item.txId, T)
    const post = article(html.seed, T + 10)
    serve([...html.rows, ...post.rows], [item], { gatewaysDown: true })

    const result = await seedReceipt(await read(post.seed.id), { asOf: NOW })
    expect(result.receipt!.storage).toEqual([])
    expect(result.receipt!.properties).toEqual([{ key: 'title', easName: 'title', uid: lower(post.title.id) }])
    expect(leftOutOf(result)).toEqual([{ key: 'html', reason: `no gateway served ${item.txId}` }])

    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.values.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it('leaves out a body whose storage seed another attester made, and the rest verifies', async () => {
    const item = upload(utf8('<p>Someone else stored this</p>'))
    const html = storageSeed('html', item.txId, T, undefined, OTHER)
    const post = article(html.seed, T + 10)
    serve([...html.rows, ...post.rows], [item])

    for (const record of [await read(post.seed.id), await read(post.seed.id, 'expand', true)]) {
      const result = await seedReceipt(record, { asOf: NOW })
      expect(result.receipt!.storage).toEqual([])
      expect(result.receipt!.properties).toEqual([{ key: 'title', easName: 'title', uid: lower(post.title.id) }])
      expect(leftOutOf(result)).toEqual([
        { key: 'html', reason: `the storage seed is attested by ${OTHER}, not by the Seed's attester` },
      ])
      const { result: checked, state } = await verify(result.receipt!)
      expect(checked.storage.status).not.toBe('failed')
      expect(checked.attestations.status).toBe('passed')
      expect(state).toBe('verified')
    }
  })

  it('leaves out a list entry naming a storage seed another attester made', async () => {
    const mine = upload(utf8('png mine'), [], 'image/png')
    const theirs = upload(utf8('png theirs'), [], 'image/png')
    const a = storageSeed('image', mine.txId, T)
    const b = storageSeed('image', theirs.txId, T + 5, undefined, OTHER)
    const seed = seedRow({ time: T + 10 })
    const version = versionRow(seed, { time: T + 11 })
    const images = propertyRow(version, { definition: 'bytes32[] image_ids', values: [[a.seed.id, b.seed.id]], time: T + 12 })
    serve([...a.rows, ...b.rows, seed, version, images], [mine, theirs])

    const record = await read(seed.id)
    const urls = { ...record, data: { ...record.data, images: [`ar://${mine.txId}`, `ar://${theirs.txId}`] } }
    for (const shown of [record, urls]) {
      const result = await seedReceipt(shown, { asOf: NOW })
      expect(result.receipt!.storage.map((e) => [e.key, e.txId])).toEqual([['images[0]', mine.txId]])
      expect(leftOutOf(result)).toEqual([
        { key: 'images', reason: `the storage seed is attested by ${OTHER}, not by the Seed's attester` },
      ])
      // Verify checks every entry of a list it follows (SPEC.md "Checks" 5): the other attester's
      // entry is not_checked, so the state is unverifiable, never altered.
      const { result: checked, state } = await verify(result.receipt!)
      expect(checked.storage.items!.map((i) => [i.key, i.status])).toEqual([
        ['images[0]', 'passed'],
        ['images[1]', 'not_checked'],
      ])
      expect(checked.attestations.status).toBe('passed')
      expect(state).toBe('unverifiable')
    }
  })

  it('hashes an untagged body again on each call rather than keeping the first bytes served', async () => {
    const body = utf8('<p>Untagged, served twice</p>')
    const item = dataItem(body, { tags: [{ name: 'Content-Type', value: 'text/html' }] })
    const html = storageSeed('html', item.txId, T)
    const post = article(html.seed, T + 10)
    serve([...html.rows, ...post.rows], [item])

    const first = await seedReceipt(await read(post.seed.id), { asOf: NOW })
    expect(first.receipt!.storage).toEqual([expect.objectContaining({ txId: item.txId, sha256: hex(body) })])

    const changed = utf8('<p>Other bytes</p>')
    serve([...html.rows, ...post.rows], [{ ...item, body: changed }])
    const second = await seedReceipt(await read(post.seed.id), { asOf: NOW })
    expect(second.receipt!.storage).toEqual([expect.objectContaining({ txId: item.txId, sha256: hex(changed) })])
  })

  it('reads at most 8 untagged bodies at a time', async () => {
    const items = Array.from({ length: 12 }, (_, i) =>
      dataItem(utf8(`<p>Untagged ${i}</p>`), { tags: [{ name: 'Content-Type', value: 'text/html' }] }),
    )
    const stored = items.map((item, i) => storageSeed('html', item.txId, T + i * 3))
    const posts = stored.map((html, i) => article(html.seed, T + 100 + i * 3))
    serve([...stored.flatMap((h) => h.rows), ...posts.flatMap((p) => p.rows)], items)
    const served = network.fetch
    let open = 0
    let most = 0
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      if (!new URL(String(input)).pathname.startsWith('/raw/')) return served(input, init)
      open++
      most = Math.max(most, open)
      try {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return await served(input, init)
      } finally {
        open--
      }
    })

    const records = await Promise.all(posts.map((p) => read(p.seed.id)))
    const results = await seedReceipts(records, { asOf: NOW })
    expect(results.every((r) => r.receipt!.storage.length === 1)).toBe(true)
    expect(most).toBe(8)
  })

  it('reads at most 8 untagged bodies at a time across records read at different times', async () => {
    const items = Array.from({ length: 12 }, (_, i) =>
      dataItem(utf8(`<p>Untagged ${i}</p>`), { tags: [{ name: 'Content-Type', value: 'text/html' }] }),
    )
    const stored = items.map((item, i) => storageSeed('html', item.txId, T + i * 3))
    const posts = stored.map((html, i) => article(html.seed, T + 100 + i * 3))
    serve([...stored.flatMap((h) => h.rows), ...posts.flatMap((p) => p.rows)], items)
    const served = network.fetch
    let open = 0
    let most = 0
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      if (!new URL(String(input)).pathname.startsWith('/raw/')) return served(input, init)
      open++
      most = Math.max(most, open)
      try {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return await served(input, init)
      } finally {
        open--
      }
    })

    // Each record read at its own second: twelve asOf groups, one hashing pass.
    const records = await Promise.all(posts.map(async (p, i) => ({ ...(await read(p.seed.id)), readAt: NOW - i })))
    const results = await seedReceipts(records)
    expect(results.map((r) => r.receipt!.asOf)).toEqual(records.map((r) => r.readAt))
    expect(results.every((r) => r.receipt!.storage.length === 1)).toBe(true)
    expect(most).toBe(8)
    expect(network.tagRequests).toHaveLength(1)
    expect(new Set(network.tagRequests[0])).toEqual(new Set(items.map((item) => item.txId)))
  })

  it('leaves out hydrated text of a record with no readAt, which may not be the attested body', async () => {
    const item = upload(utf8('<p>Read locally</p>'))
    const html = storageSeed('html', item.txId, T)
    const post = article(html.seed, T + 10)
    serve([...html.rows, ...post.rows], [item])

    const { readAt: _, ...local } = await read(post.seed.id, 'expand', true)
    expect(local.data.html).toContain('Read locally')
    const result = await seedReceipt(local, { asOf: NOW })
    expect(result.receipt!.storage).toEqual([])
    expect(leftOutOf(result)).toEqual([{ key: 'html', reason: 'shows other content than the attestation at asOf' }])

    const { readAt: __, ...byUid } = await read(post.seed.id)
    const fromUid = await seedReceipt(byUid, { asOf: NOW })
    expect(fromUid.receipt!.storage).toEqual([expect.objectContaining({ key: 'html', txId: item.txId })])
  })

  it('asks for the tags of a body two records share once, and gives each record its entry', async () => {
    const body = utf8('<p>Shared</p>')
    const item = upload(body)
    const html = storageSeed('html', item.txId, T)
    const one = article(html.seed, T + 10)
    const two = article(html.seed, T + 20)
    serve([...html.rows, ...one.rows, ...two.rows], [item])

    const results = await seedReceipts([await read(one.seed.id), await read(two.seed.id)], { asOf: NOW })
    expect(network.tagRequests).toEqual([[item.txId]])
    const entry = { key: 'html', uid: lower(html.id.id), storageSeedUid: lower(html.seed.id), txId: item.txId, sha256: hex(body) }
    expect(results.map((r) => r.receipt!.storage)).toEqual([[entry], [entry]])

    for (const result of results) {
      const { result: checked } = await verify(result.receipt!)
      expect(checked.storage.status).toBe('passed')
    }
  })
})

describe('what a shown string names', () => {
  const OTHER_CONTENT = 'shows other content than the attestation at asOf'
  const otherId = 'z'.repeat(43)

  it.each([
    ['an empty string', ''],
    ['a bare id of another transaction', otherId],
    ['a relative /raw path to another transaction', `/raw/${otherId}`],
    ['another transaction on a host that is no gateway', `https://cdn.example.com/${otherId}`],
    ['a URL that is no Arweave link', 'https://example.com/other.png'],
    ['a URL with an unencoded space', 'https://example.com/an image.png'],
  ])('leaves out an Html field showing %s', async (_, shown) => {
    const item = upload(utf8(`<p>Attested ${shown}</p>`))
    const html = storageSeed('html', item.txId, T)
    const post = article(html.seed, T + 10)
    serve([...html.rows, ...post.rows], [item])

    const record = await read(post.seed.id)
    const result = await seedReceipt({ ...record, data: { ...record.data, html: shown } }, { asOf: NOW })
    expect(result.receipt!.storage).toEqual([])
    expect(leftOutOf(result)).toEqual([{ key: 'html', reason: OTHER_CONTENT }])
  })

  it('takes a bare id of the attested transaction as naming it', async () => {
    const item = upload(utf8('<p>Bare id</p>'))
    const html = storageSeed('html', item.txId, T)
    const post = article(html.seed, T + 10)
    serve([...html.rows, ...post.rows], [item])

    const record = await read(post.seed.id)
    const result = await seedReceipt({ ...record, data: { ...record.data, html: item.txId } }, { asOf: NOW })
    expect(result.receipt!.storage).toEqual([expect.objectContaining({ key: 'html', txId: item.txId })])
  })

  it('takes prose that starts like a scheme as a body, not an address', async () => {
    const item = upload(utf8('<p>Note: prose</p>'))
    const html = storageSeed('html', item.txId, T)
    const post = article(html.seed, T + 10)
    serve([...html.rows, ...post.rows], [item])

    const record = await read(post.seed.id)
    const result = await seedReceipt({ ...record, data: { ...record.data, html: 'Note: prose' } }, { asOf: NOW })
    expect(result.receipt!.storage).toEqual([expect.objectContaining({ key: 'html', txId: item.txId })])
    expect(leftOutOf(result)).toEqual([])
  })

  it('takes text as a body only for Html: an Image showing text is left out', async () => {
    const item = upload(utf8('png'), [], 'image/png')
    const image = storageSeed('image', item.txId, T)
    const seed = seedRow({ time: T + 10 })
    const version = versionRow(seed, { time: T + 11 })
    const cover = propertyRow(version, { definition: 'bytes32 image_id', values: [image.seed.id], time: T + 12 })
    serve([...image.rows, seed, version, cover], [item])

    const record = await read(seed.id)
    const result = await seedReceipt({ ...record, data: { ...record.data, image: 'A caption' } }, { asOf: NOW })
    expect(result.receipt!.storage).toEqual([])
    expect(leftOutOf(result)).toEqual([{ key: 'image', reason: OTHER_CONTENT }])
  })

  describe('in a list', () => {
    /** A post whose `image_ids` list attests `targets`. */
    const listOf = (field: string, targets: string[], time = T + 50) => {
      const seed = seedRow({ time })
      const version = versionRow(seed, { time: time + 1 })
      const list = propertyRow(version, { definition: `bytes32[] ${field}`, values: [targets], time: time + 2 })
      return { seed, rows: [seed, version, list] }
    }
    const showing = async (uid: string, key: string, shown: unknown[]) => {
      const record = await read(uid)
      return seedReceipt({ ...record, data: { ...record.data, [key]: shown } }, { asOf: NOW })
    }

    it('matches URLs shown in reverse to their attested positions', async () => {
      const first = upload(utf8('list png one'), [], 'image/png')
      const second = upload(utf8('list png two'), [], 'image/png')
      const a = storageSeed('image', first.txId, T)
      const b = storageSeed('image', second.txId, T + 5)
      const post = listOf('image_ids', [a.seed.id, b.seed.id])
      serve([...a.rows, ...b.rows, ...post.rows], [first, second])

      const result = await showing(post.seed.id, 'images', [
        `https://arweave.net/raw/${second.txId}`,
        `ar://${first.txId}`,
      ])
      expect(result.receipt!.storage.map((e) => [e.key, e.txId])).toEqual([
        ['images[0]', first.txId],
        ['images[1]', second.txId],
      ])
      expect(leftOutOf(result)).toEqual([])
      const { result: checked } = await verify(result.receipt!)
      expect(checked.storage.status).toBe('passed')
    })

    it('leaves out a URL naming no attested body', async () => {
      const item = upload(utf8('list png three'), [], 'image/png')
      const a = storageSeed('image', item.txId, T)
      const post = listOf('image_ids', [a.seed.id])
      serve([...a.rows, ...post.rows], [item])

      const result = await showing(post.seed.id, 'images', [`https://arweave.net/raw/${otherId}`])
      expect(result.receipt!.storage).toEqual([])
      expect(leftOutOf(result)).toEqual([{ key: 'images', reason: OTHER_CONTENT }])
    })

    it('gives the unreadable id as the reason when an attested body could be the one shown', async () => {
      const a = storageSeed('image', `0x${'0'.repeat(62)}20`, T, 'bytes32 storage_transaction_id')
      const post = listOf('image_ids', [a.seed.id])
      serve([...a.rows, ...post.rows], [])

      const result = await showing(post.seed.id, 'images', [`https://arweave.net/raw/${otherId}`])
      expect(leftOutOf(result)).toEqual([{ key: 'images', reason: 'no recoverable transaction id' }])
    })

    it('gives the unknown seed as the reason when read 2 has no attested target', async () => {
      const missing = `0x${'ab'.repeat(32)}`
      const post = listOf('image_ids', [missing])
      serve(post.rows, [])

      const result = await showing(post.seed.id, 'images', [`https://arweave.net/raw/${otherId}`])
      expect(leftOutOf(result)).toEqual([{ key: 'images', reason: `the EAS indexer has no Seed ${missing} at ${NOW}` }])
    })

    it('leaves out text in a list of ordinary seeds as differing', async () => {
      const seed = seedRow({ definition: 'bytes32 identity', time: T })
      const version = versionRow(seed, { time: T + 1 })
      const name = propertyRow(version, { definition: 'string name', values: ['Ada'], time: T + 2 })
      const post = listOf('author_identity_ids', [seed.id])
      serve([seed, version, name, ...post.rows], [])

      const result = await showing(post.seed.id, 'authors', ['Ada'])
      expect(result.receipt!.related).toEqual([])
      expect(leftOutOf(result)).toEqual([{ key: 'authors', reason: 'differs from the attestation at asOf' }])
    })

    it('leaves out a body in a list of Html, since nothing says which entry it is', async () => {
      const item = upload(utf8('<p>List body</p>'))
      const html = storageSeed('html', item.txId, T)
      const post = listOf('html_ids', [html.seed.id])
      serve([...html.rows, ...post.rows], [item])

      const result = await showing(post.seed.id, 'htmls', ['<p>List body</p>'])
      expect(result.receipt!.storage).toEqual([])
      expect(leftOutOf(result)).toEqual([
        { key: 'htmls', reason: 'shows a body without naming which attested entry it is' },
      ])
    })

    it('leaves out text in a list of images as other content', async () => {
      const item = upload(utf8('list png four'), [], 'image/png')
      const a = storageSeed('image', item.txId, T)
      const post = listOf('image_ids', [a.seed.id])
      serve([...a.rows, ...post.rows], [item])

      const result = await showing(post.seed.id, 'images', ['A caption'])
      expect(leftOutOf(result)).toEqual([{ key: 'images', reason: OTHER_CONTENT }])
    })
  })
})
