import { DEFAULT_ARWEAVE_GATEWAYS } from '@seedprotocol/arweave'
import { describe, expect, it } from 'vitest'

import { DEFAULT_GATEWAYS } from '../src/checks/urls.js'
import { seedVerificationState } from '../src/state.js'
import type { IndexerRow } from '../src/eas/indexer.js'
import { verifySeed, type SeedRecordLike } from '../src/verifySeed.js'
import type { SeedVerification, VerifySeedOptions } from '../src/types.js'
import { dataItem, utf8 } from './fixtures/dataItem.js'
import {
  AUTHOR,
  ENDPOINT,
  type EasRowFields,
  fakeEas,
  OTHER,
  propertyRow,
  seedRow,
  versionRow,
  ZERO_UID,
} from './fixtures/eas.js'

const GATEWAY = 'https://gateway.example.test'
const SECOND = 'https://second.example.test'
const APP = 'https://app.example.test/arweave'
const RPC = 'http://localhost:8545'

type Item = ReturnType<typeof dataItem>

/** What one gateway holds: nothing for an id it lacks, and `serve` overrides the bytes of one. */
type Gateway = { items: Item[]; serve?: Uint8Array; down?: boolean }

const storageSeed = (model: string, tx: string, fields: EasRowFields = {}) => {
  const seed = seedRow({ definition: `bytes32 ${model}`, time: 100, ...fields })
  const version = versionRow(seed, { time: 110, attester: fields.attester })
  const property = propertyRow(version, {
    definition: 'string storage_transaction_id',
    values: [tx],
    time: 120,
    attester: fields.attester,
  })
  return { seed, version, property, rows: [seed, version, property] }
}

const IMAGE_LINK = `https://arweave.net/raw/${'i'.repeat(43)}`
const BODY = `<p>A post</p><img src="${IMAGE_LINK}">`
const post = dataItem(utf8(BODY))
const html = storageSeed('html', post.txId)

const seed = seedRow({ time: 100 })
const version = versionRow(seed, { time: 110 })
const title = propertyRow(version, { time: 120, values: ['Hello'] })
const body = propertyRow(version, { definition: 'bytes32 html', values: [html.seed.id], time: 120 })
const ROWS = [seed, version, title, body, ...html.rows]

const record = (data: Record<string, unknown> = {}, rows: Partial<SeedRecordLike> = {}): SeedRecordLike => ({
  seedUid: seed.id,
  versionUid: version.id,
  schemaName: 'post',
  data: {
    seedUid: seed.id,
    SeedUid: seed.id,
    versionUid: version.id,
    attester: AUTHOR,
    Attester: AUTHOR,
    timeCreated: 100,
    title: 'Hello',
    html: BODY,
    ...data,
  },
  ...rows,
})

/** The ABI encoding `getAttestation` returns for `row`, or a zeroed struct. */
function encodeAttestation(row: IndexerRow | undefined, changes: Partial<IndexerRow> = {}): string {
  const word = (hex: string) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0')
  const number = (n: number) => word(n.toString(16))
  const value = row ? { ...row, ...changes } : undefined
  const data = value?.data.slice(2) ?? ''
  const head = value
    ? [
        word(value.id),
        word(value.schemaId),
        number(value.time),
        number(value.expirationTime),
        number(value.revocationTime),
        word(value.refUID),
        word(value.recipient),
        word(value.attester),
        number(value.revocable ? 1 : 0),
      ]
    : Array.from({ length: 9 }, () => number(0))
  const padded = data.padEnd(Math.ceil(data.length / 64) * 64, '0')
  return `0x${number(32)}${head.join('')}${number(320)}${number(data.length / 2)}${padded}`
}

type World = {
  rows?: IndexerRow[]
  items?: Item[]
  gateways?: Record<string, Gateway>
  easDown?: (operation: { operationName: string; variables: any }) => boolean
  rpc?: {
    chainId?: number
    down?: boolean
    missing?: string[]
    changes?: Record<string, Partial<IndexerRow>>
  }
}

function world({ rows = ROWS, items = [post], gateways, easDown, rpc }: World = {}) {
  const eas = fakeEas(rows)
  const held = gateways ?? { [GATEWAY]: { items } }
  const calls: string[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push(url)
    if (url === ENDPOINT) {
      if (easDown?.(JSON.parse(String(init?.body)))) return new Response('no', { status: 503 })
      return eas.fetch(input, init)
    }
    if (url === RPC) {
      if (rpc?.down) throw new TypeError('fetch failed')
      const request = JSON.parse(String(init?.body))
      if (request.method === 'eth_chainId') {
        return Response.json({ result: `0x${(rpc?.chainId ?? 11155420).toString(16)}` })
      }
      const uid = `0x${request.params[0].data.slice(10)}`
      const row = rpc?.missing?.includes(uid) ? undefined : rows.find((r) => r.id === uid)
      return Response.json({ result: encodeAttestation(row, rpc?.changes?.[uid]) })
    }
    const [origin, gateway] = Object.entries(held).find(([base]) => url.startsWith(`${base}/`)) ?? []
    if (!origin || !gateway || gateway.down) throw new TypeError('fetch failed')
    const path = url.slice(origin.length)
    if (path === '/graphql') {
      const { id } = JSON.parse(String(init?.body)).variables
      const found = gateway.items.find((item) => item.txId === id)
      const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')
      const transaction = found && {
        id,
        signature: b64(found.header.signature),
        owner: { key: b64(found.header.owner) },
        recipient: '',
        anchor: b64(found.header.anchor),
        tags: found.header.tags,
      }
      return Response.json({ data: { transaction: transaction ?? null } })
    }
    const found = gateway.items.find((item) => path === `/raw/${item.txId}`)
    return found ? new Response((gateway.serve ?? found.body) as BodyInit) : new Response('no', { status: 404 })
  }) as typeof globalThis.fetch
  return { fetch, calls }
}

const run = (
  subject: SeedRecordLike = record(),
  setup: World = {},
  options: VerifySeedOptions = { asOf: 1000 },
) => verifySeed(subject, { easEndpoint: ENDPOINT, gateways: [GATEWAY], fetch: world(setup).fetch, ...options })

const statuses = ({ attestations, values, storage, currency, revocation }: SeedVerification) => ({
  attestations: attestations.status,
  values: values.status,
  storage: storage.status,
  currency: currency.status,
  revocation: revocation.status,
})
const PASSED = {
  attestations: 'passed',
  values: 'passed',
  storage: 'passed',
  currency: 'passed',
  // No rpcUrl: the indexer alone doesn't confirm it.
  revocation: 'not_checked',
}
const item = (result: SeedVerification, check: 'values' | 'storage' | 'attestations' | 'revocation', key: string) =>
  result[check].items?.find((i) => i.key === key)

describe('verifySeed', () => {
  it('passes every check for a matching record', async () => {
    const result = await run()
    expect(statuses(result)).toEqual(PASSED)
    expect(result).toMatchObject({ seedUid: seed.id, versionUid: version.id, attester: AUTHOR, asOf: 1000 })
    expect(result.attestations.detail).toContain(`attested by ${AUTHOR}`)
    expect(item(result, 'values', 'title')).toEqual({ key: 'title', status: 'passed', uid: title.id })
    expect(item(result, 'storage', 'html')).toMatchObject({ status: 'passed', uid: html.property.id })
    expect(result.related).toEqual({})
  })

  it('fails values for a changed title', async () => {
    const result = await run(record({ title: 'Changed' }))
    expect(statuses(result)).toEqual({ ...PASSED, values: 'failed' })
    expect(item(result, 'values', 'title')).toMatchObject({ status: 'failed', uid: title.id })
  })

  it.each(['attester', 'Attester', 'seedUid', 'versionUid'])('fails values when %s names another', async (key) => {
    const result = await run(record({ [key]: key.toLowerCase() === 'attester' ? OTHER : ZERO_UID }))
    expect(item(result, 'values', key)).toMatchObject({ status: 'failed' })
  })

  it('reports a computed key and an attested key the record leaves out, without failing', async () => {
    const subject = record({ readingTime: '2 min' })
    const { title: _, ...data } = subject.data
    const result = await run({ ...subject, data })
    expect(statuses(result)).toEqual(PASSED)
    expect(item(result, 'values', 'readingTime')).toEqual({ key: 'readingTime', status: 'unattested' })
    expect(item(result, 'values', 'title')).toMatchObject({ status: 'omitted', uid: title.id })
  })

  it('does not run values when nothing in the record can be compared', async () => {
    const result = await run({ ...record(), data: { computed: 'x' } })
    expect(result.values.status).toBe('not_checked')
  })

  const patch = propertyRow(version, { time: 500, values: ['Patched'] })

  it('passes an earlier value without asOf, as outdated', async () => {
    const result = await run(record(), { rows: [...ROWS, patch] }, {})
    expect(statuses(result)).toEqual({ ...PASSED, currency: 'failed' })
    expect(result.currency.changed).toEqual(['title'])
    expect(item(result, 'values', 'title')).toMatchObject({ status: 'passed', uid: title.id })
  })

  it('fails an earlier value at an asOf after it was replaced', async () => {
    const result = await run(record(), { rows: [...ROWS, patch] })
    expect(result.values.status).toBe('failed')
  })

  it('is outdated by a patch after asOf', async () => {
    const result = await run(record(), { rows: [...ROWS, patch] }, { asOf: 200 })
    expect(statuses(result)).toEqual({ ...PASSED, currency: 'failed' })
    expect(result.currency.changed).toEqual(['title'])
  })

  it('is outdated by a newer Version', async () => {
    const newer = versionRow(seed, { time: 600 })
    const theirs = [newer, propertyRow(newer, { time: 610, values: ['Hello'] })]
    const result = await run(record(), { rows: [...ROWS, ...theirs] })
    expect(statuses(result)).toEqual({ ...PASSED, currency: 'failed' })
    expect(result.currency.latestVersionUid).toBe(newer.id)
    // The newer Version has the same title and no body.
    expect(result.currency.changed).toEqual(['html'])
  })

  it('fails revocation for a revoked shown value', async () => {
    const revoked = propertyRow(version, { time: 120, values: ['Hello'], revocationTime: 2000 })
    const result = await run(record(), { rows: [seed, version, revoked, body, ...html.rows] })
    expect(result.values.status).toBe('passed')
    expect(result.revocation.status).toBe('failed')
    expect(item(result, 'revocation', 'title')).toMatchObject({ status: 'failed', uid: revoked.id })
  })

  it('ignores a property and a Version from another attester', async () => {
    const theirs = versionRow(seed, { time: 700, attester: OTHER })
    const forged = propertyRow(version, { time: 700, values: ['Theirs'], attester: OTHER })
    expect(statuses(await run(record(), { rows: [...ROWS, theirs, forged] }, {}))).toEqual(PASSED)
    expect((await run(record({ title: 'Theirs' }), { rows: [...ROWS, forged] })).values.status).toBe('failed')
  })

  it("fails attestations for a record naming another attester's Version", async () => {
    const theirs = versionRow(seed, { time: 700, attester: OTHER })
    const result = await run(record({}, { versionUid: theirs.id }), { rows: [...ROWS, theirs] })
    expect(result.attestations).toMatchObject({ status: 'failed' })
    expect(result.attestations.detail).toContain(OTHER)
    expect(result.values.status).toBe('not_checked')
  })

  it('fails attestations for a row whose uid does not recompute, and does not rely on it', async () => {
    const forged = { ...title, data: propertyRow(version, { values: ['Forged'] }).data }
    const result = await run(record({ title: 'Forged' }), { rows: [seed, version, forged, body, ...html.rows] })
    expect(result.attestations.status).toBe('failed')
    expect(item(result, 'values', 'title')).toMatchObject({ status: 'not_checked' })
  })

  it('does not fail a seed or Version the indexer does not have', async () => {
    for (const rows of [[], [seed]]) {
      const result = await run(record(), { rows })
      expect(new Set(Object.values(statuses(result)))).toEqual(new Set(['not_checked']))
    }
  })

  describe('services down', () => {
    it('checks nothing and fails nothing with the indexer down', async () => {
      const result = await run(record(), { easDown: () => true })
      expect(new Set(Object.values(statuses(result)))).toEqual(new Set(['not_checked']))
    })

    it('fails nothing when any one indexer request fails', async () => {
      for (let failing = 0; failing < 8; failing++) {
        let n = 0
        const result = await run(record(), { easDown: () => n++ === failing }, {})
        expect(Object.values(statuses(result))).not.toContain('failed')
      }
    })

    it('leaves storage not_checked with the gateway down', async () => {
      const result = await run(record(), { gateways: { [GATEWAY]: { items: [], down: true } } })
      expect(statuses(result)).toEqual({ ...PASSED, storage: 'not_checked', values: 'not_checked' })
      expect(item(result, 'values', 'title')?.status).toBe('passed')
      expect(result.storage.detail).toContain(GATEWAY)
    })

    it('needs no network for a chain without an indexer', async () => {
      const { fetch, calls } = world()
      const result = await verifySeed(record(), { chainId: 424242, fetch })
      expect(new Set(Object.values(statuses(result)))).toEqual(new Set(['not_checked']))
      expect(calls).toEqual([])
    })
  })

  describe('stored content', () => {
    it('fails values, not storage, for a changed Html body', async () => {
      const result = await run(record({ html: `${BODY}<script></script>` }))
      expect(statuses(result)).toEqual({ ...PASSED, values: 'failed' })
      expect(item(result, 'values', 'html')?.status).toBe('failed')
      expect(item(result, 'storage', 'html')?.status).toBe('passed')
    })

    const rehosted = BODY.replace('https://arweave.net', APP)

    it('passes a body with links re-hosted onto a link base, and only then', async () => {
      const passed = await run(record({ html: rehosted }), {}, { asOf: 1000, linkBases: [APP] })
      expect(statuses(passed)).toEqual(PASSED)
      expect((await run(record({ html: rehosted }))).values.status).toBe('failed')
    })

    it('takes the body from options.bodies over the record', async () => {
      const subject = record({ html: '<p>sanitized</p>' })
      const result = await run(subject, {}, { asOf: 1000, bodies: { html: utf8(BODY) } })
      expect(statuses(result)).toEqual(PASSED)
      const wrong = await run(record(), {}, { asOf: 1000, bodies: { html: 'other' } })
      expect(wrong.values.status).toBe('failed')
    })

    it('compares a URL by its transaction id', async () => {
      expect(statuses(await run(record({ html: `${GATEWAY}/raw/${post.txId}` })))).toEqual(PASSED)
      const other = await run(record({ html: `${GATEWAY}/raw/${'x'.repeat(43)}` }))
      expect(other.values.status).toBe('failed')
    })

    it('compares a relation uid, and still checks the stored content', async () => {
      const result = await run(record({ html: html.seed.id }))
      expect(statuses(result)).toEqual(PASSED)
      expect(item(result, 'storage', 'html')?.status).toBe('passed')
      expect((await run(record({ html: seed.id }))).values.status).toBe('failed')
    })

    const flipped = utf8(BODY.replace('A post', 'A lost'))

    it('takes a body that matches its id, whatever bytes the gateway serves', async () => {
      const result = await run(record(), { gateways: { [GATEWAY]: { items: [post], serve: flipped } } })
      expect(statuses(result)).toEqual(PASSED)
    })

    const lying = { gateways: { [GATEWAY]: { items: [post], serve: flipped } } }

    it('leaves a body not_checked when no gateway serves the right bytes', async () => {
      const result = await run(record({ html: '<p>edited</p>' }), lying)
      expect(statuses(result)).toEqual({ ...PASSED, values: 'not_checked', storage: 'not_checked' })
      expect(result.storage.detail).toContain("don't match the transaction id")
    })

    it('asks the next gateway after one serving other bytes', async () => {
      const subject = record({ html: `${GATEWAY}/raw/${post.txId}` })
      const gateways = { [GATEWAY]: { items: [post], serve: flipped }, [SECOND]: { items: [post] } }
      const result = await run(subject, { gateways }, { asOf: 1000, gateways: [GATEWAY, SECOND] })
      expect(item(result, 'storage', 'html')?.status).toBe('passed')
    })

    it('names the gateways that have not indexed the item', async () => {
      const result = await run(record(), { items: [] })
      expect(result.storage).toMatchObject({ status: 'not_checked' })
      expect(result.storage.detail).toContain(`not indexed by ${GATEWAY}`)
    })

    const withTx = (tx: ReturnType<typeof storageSeed>) => ({
      rows: [seed, version, title, propertyRow(version, { definition: 'bytes32 html', values: [tx.seed.id], time: 120 }), ...tx.rows],
    })

    const legacy = (value: string) => {
      const stored = storageSeed('html', post.txId)
      const property = propertyRow(stored.version, {
        definition: 'bytes32 storage_transaction_id',
        values: [value],
        time: 120,
      })
      return { ...stored, property, rows: [stored.seed, stored.version, property] }
    }

    it('reads a transaction id from the legacy bytes32 schema', async () => {
      const word = `0x${Buffer.from(post.txId, 'base64url').toString('hex')}`
      expect(statuses(await run(record(), withTx(legacy(word))))).toEqual(PASSED)
    })

    it('does not fail the legacy 0x…20 value', async () => {
      const bad = `0x${'20'.padStart(64, '0')}`
      for (const html of [BODY, `${GATEWAY}/raw/${bad}`]) {
        const result = await run(record({ html }), withTx(legacy(bad)))
        expect(item(result, 'storage', 'html')).toMatchObject({
          status: 'not_checked',
          detail: 'no recoverable transaction id',
        })
        expect(Object.values(statuses(result))).not.toContain('failed')
      }
    })

    it("does not check content behind another attester's storage seed", async () => {
      const theirs = storageSeed('html', post.txId, { attester: OTHER })
      const result = await run(record(), withTx(theirs))
      expect(statuses(result)).toEqual({ ...PASSED, values: 'not_checked', storage: 'not_checked' })
    })

    it('is outdated by a new transaction id on the storage seed', async () => {
      const edited = dataItem(utf8('<p>Edited</p>'))
      const patch = propertyRow(html.version, {
        definition: 'string storage_transaction_id',
        values: [edited.txId],
        time: 500,
      })
      const setup = { rows: [...ROWS, patch], items: [post, edited] }
      for (const asOf of [200, undefined]) {
        const result = await run(record(), setup, { asOf })
        expect(statuses(result)).toEqual({ ...PASSED, currency: 'failed' })
        expect(result.currency.changed).toEqual(['html'])
      }
    })

    it('does not let an earlier envelope vouch for a changed body', async () => {
      const envelope = dataItem(utf8('seed-private/v1\n…'), {
        tags: [{ name: 'Seed-Encryption', value: 'seed-private/v1' }],
      })
      const old = propertyRow(html.version, {
        definition: 'string storage_transaction_id',
        values: [envelope.txId],
        time: 115,
      })
      const setup = { rows: [...ROWS, old], items: [post, envelope] }
      const result = await run(record({ html: '<p>edited</p>' }), setup, {})
      expect(result.values.status).toBe('failed')
    })

    it('does not rely on a storage seed row that does not recompute', async () => {
      const forged = { ...html.seed, time: 101 }
      const result = await run(record(), { rows: [seed, version, title, body, forged, html.version, html.property] })
      expect(result.attestations.status).toBe('failed')
      expect(item(result, 'storage', 'html')?.status).toBe('not_checked')
    })

    it('checks only the envelope of an encrypted body', async () => {
      const envelope = dataItem(utf8('seed-private/v1\n…'), {
        tags: [{ name: 'Seed-Encryption', value: 'seed-private/v1' }],
      })
      const stored = storageSeed('html', envelope.txId)
      const setup = { ...withTx(stored), items: [envelope] }
      const decrypted = await run(record(), setup)
      expect(statuses(decrypted)).toEqual(PASSED)
      expect(item(decrypted, 'values', 'html')).toMatchObject({
        status: 'not_checked',
        detail: 'encrypted; the stored envelope was checked',
      })
      const passedEnvelope = await run(record(), setup, { asOf: 1000, bodies: { html: envelope.body } })
      expect(item(passedEnvelope, 'values', 'html')?.status).toBe('passed')
    })
  })

  describe('values as a record holds them', () => {
    const wallet = propertyRow(version, { definition: 'address wallet', values: [AUTHOR], time: 120 })
    const HASH = `0x${'ab'.repeat(32)}`
    const digest = propertyRow(version, { definition: 'bytes32 digest', values: [HASH], time: 120 })
    const tags = propertyRow(version, { definition: 'bytes32[] topic_tag_ids', values: [[HASH]], time: 120 })
    const flag = propertyRow(version, { definition: 'bool pinned', values: [true], time: 120 })
    const counts = propertyRow(version, { definition: 'uint256[] counts', values: [[1n, 2n]], time: 120 })
    const rows = [...ROWS, wallet, digest, tags, flag, counts]
    const upper = `0x${'AB'.repeat(32)}`

    it('ignores the case of address, bytes32 and bytes32[] values', async () => {
      const data = { wallet: AUTHOR.toLowerCase(), digest: upper, topics: [upper], pinned: 'true', counts: '["1","2"]' }
      const result = await run(record(data), { rows })
      expect(statuses(result)).toEqual(PASSED)
      for (const key of Object.keys(data)) expect(item(result, 'values', key)?.status).toBe('passed')
    })

    it('fails a list that has another length or order, or a value of another type', async () => {
      for (const data of [{ topics: [HASH, HASH] }, { topics: HASH }, { pinned: true }, { counts: '["2","1"]' }]) {
        expect((await run(record(data), { rows })).values.status).toBe('failed')
      }
    })

    const two = [
      propertyRow(version, { definition: 'bytes32[] author_identity_ids', values: [[HASH]], time: 120 }),
      propertyRow(version, { definition: 'bytes32[] author_bio_identity_ids', values: [[upper.replace('A', 'C')]], time: 120 }),
    ]

    it('does not guess between two lists sharing a key', async () => {
      const result = await run(record({ authors: [HASH] }), { rows: [...ROWS, ...two] })
      expect(item(result, 'values', 'authors')).toMatchObject({
        status: 'not_checked',
        detail: 'ambiguous list key; pass models',
      })
      expect(result.values.status).toBe('not_checked')
    })

    it('matches a list under the key the models give it', async () => {
      const models = {
        Post: {
          properties: {
            authors: { type: 'List', ref: 'Identity' },
            authorBios: { type: 'List', ref: 'Identity' },
          },
        },
      }
      const result = await run(record({ authors: [HASH] }), { rows: [...ROWS, ...two] }, { asOf: 1000, models })
      expect(item(result, 'values', 'authors')?.status).toBe('passed')
    })
  })

  describe('a List whose related model was renamed (ADR 0043)', () => {
    const BEFORE = `0x${'ab'.repeat(32)}`
    const AFTER = `0x${'cd'.repeat(32)}`
    const lists = [
      propertyRow(version, { definition: 'bytes32[] author_author_ids', values: [[BEFORE]], time: 120 }),
      propertyRow(version, { definition: 'bytes32[] author_writer_ids', values: [[AFTER]], time: 130 }),
    ]
    const models = {
      Post: { properties: { authors: { type: 'List', ref: 'Writer' } } },
      Writer: { previousNames: ['Author'], properties: {} },
    }
    const check = (value: string, asOf = 1000) =>
      run(record({ authors: [value] }), { rows: [...ROWS, ...lists] }, { asOf, models })

    it('holds the newest, and nothing is reported left out', async () => {
      const result = await check(AFTER)
      expect(item(result, 'values', 'authors')?.status).toBe('passed')
      expect(result.values.items!.filter(({ status }) => status === 'omitted')).toEqual([])
      expect((await check(BEFORE)).values.status).toBe('failed')
    })

    it('reports a value replaced under the new name as changed since', async () => {
      const result = await check(BEFORE, 125)
      expect(item(result, 'values', 'authors')?.status).toBe('passed')
      expect(result.currency.changed).toEqual(['authors'])
    })
  })

  describe('related seeds', () => {
    const author = seedRow({ definition: 'bytes32 identity', time: 100, attester: OTHER })
    const authorVersion = versionRow(author, { time: 110, attester: OTHER })
    const name = propertyRow(authorVersion, { definition: 'string name', values: ['Ada'], time: 120, attester: OTHER })
    const link = propertyRow(version, { definition: 'bytes32 author_id', values: [author.id], time: 120 })
    const rows = [...ROWS, link, author, authorVersion, name]
    const nested = (data: Record<string, unknown> = {}) => ({
      seedUid: author.id,
      attester: OTHER,
      timeCreated: 100,
      name: 'Ada',
      ...data,
    })

    it('verifies a nested object with its own attester', async () => {
      const result = await run(record({ author: nested() }), { rows })
      expect(statuses(result)).toEqual(PASSED)
      expect(statuses(result.related.author!)).toEqual(PASSED)
      expect(result.related.author).toMatchObject({ attester: OTHER, versionUid: authorVersion.id })
    })

    it('reports a changed nested value on the nested result', async () => {
      const result = await run(record({ author: nested({ name: 'Eve' }) }), { rows })
      expect(result.related.author!.values.status).toBe('failed')
    })

    it('fails a nested object that is another seed', async () => {
      const result = await run(record({ author: nested({ seedUid: seed.id }) }), { rows })
      expect(result.values.status).toBe('failed')
    })

    it('without asOf, passes a value from an earlier Version of a related seed, as outdated', async () => {
      const newer = versionRow(author, { time: 600, attester: OTHER })
      const renamed = propertyRow(newer, { definition: 'string name', values: ['Ada L.'], time: 610, attester: OTHER })
      const setup = { rows: [...rows, newer, renamed] }
      const result = await run(record({ author: nested() }), setup, {})
      expect(result.related.author!.values.status).toBe('passed')
      expect(result.currency).toMatchObject({ status: 'failed', changed: ['author'] })
      const forged = await run(record({ author: nested({ name: 'Eve' }) }), setup, {})
      expect(forged.related.author!.values.status).toBe('failed')
    })

    it('compares only the uid when the record holds one', async () => {
      const result = await run(record({ author: author.id }), { rows })
      expect(statuses(result)).toEqual(PASSED)
      expect(result.related).toEqual({})
    })

    it('is outdated by a newer Version of a related seed', async () => {
      const newer = versionRow(author, { time: 600, attester: OTHER })
      const result = await run(record({ author: nested() }), { rows: [...rows, newer] }, { asOf: 500 })
      expect(result.related.author!.currency.latestVersionUid).toBe(newer.id)
      expect(result.currency).toMatchObject({ status: 'failed', changed: ['author'] })
    })

    const image = dataItem(utf8('image bytes'), { tags: [{ name: 'Content-Type', value: 'image/png' }] })
    const stored = storageSeed('image', image.txId)
    const cover = propertyRow(version, { definition: 'bytes32 cover', values: [stored.seed.id], time: 120 })
    const imageSetup = { rows: [...ROWS, cover, ...stored.rows], items: [post, image] }
    const clone = (arweaveUrl: string) => ({
      seedUid: stored.seed.id,
      schemaName: 'image',
      storage_transaction_id: image.txId,
      storageTransactionId: image.txId,
      arweaveUrl,
    })

    it('checks an expanded image, its content and its URL', async () => {
      const result = await run(record({ cover: clone(`${GATEWAY}/raw/${image.txId}`) }), imageSetup)
      expect(statuses(result)).toEqual(PASSED)
      expect(statuses(result.related.cover!)).toEqual(PASSED)
      expect(item(result, 'storage', 'cover')?.status).toBe('passed')
      const swapped = await run(record({ cover: clone(`${GATEWAY}/raw/${post.txId}`) }), imageSetup)
      expect(swapped.related.cover!.values.status).toBe('failed')
    })
  })

  it('does not pass revocation on the word of the indexer alone', async () => {
    const result = await run(record())
    expect(result.revocation).toMatchObject({ status: 'not_checked' })
    expect(result.revocation.detail).toContain('the EAS indexer was trusted for this (no rpcUrl)')
    expect(seedVerificationState(result)).toEqual({
      state: 'verified',
      reasons: [`revocation: not checked; ${result.revocation.detail}`],
    })
  })

  describe('with an rpcUrl', () => {
    const options = { asOf: 1000, rpcUrl: RPC }

    it('confirms on chain', async () => {
      const result = await run(record(), {}, options)
      expect(statuses(result)).toEqual({ ...PASSED, revocation: 'passed' })
      expect(result.revocation.detail).toContain('confirmed on chain')
    })

    it('fails revocation for a uid the chain has revoked', async () => {
      const result = await run(record(), { rpc: { changes: { [title.id]: { revocationTime: 900 } } } }, options)
      expect(statuses(result)).toEqual({ ...PASSED, revocation: 'failed' })
    })

    it('fails attestations for a uid the contract lacks or holds differently', async () => {
      for (const rpc of [{ missing: [title.id] }, { changes: { [title.id]: { time: 999 } } }]) {
        const result = await run(record(), { rpc }, options)
        expect(statuses(result)).toEqual({ ...PASSED, attestations: 'failed', revocation: 'passed' })
        expect(item(result, 'attestations', 'title')?.status).toBe('failed')
      }
    })

    it('says the indexer was trusted when the RPC is down', async () => {
      const result = await run(record(), { rpc: { down: true } }, options)
      expect(statuses(result)).toEqual({ ...PASSED, revocation: 'not_checked' })
      expect(result.revocation.detail).toContain('indexer was trusted')
    })

    it('reads nothing on chain from an RPC for another chain', async () => {
      const result = await run(record(), { rpc: { chainId: 1, missing: [title.id] } }, options)
      expect(statuses(result)).toEqual({ ...PASSED, revocation: 'not_checked' })
      expect(result.revocation.detail).toContain('rpcUrl serves chain 1')
    })
  })

  describe('two rows under one uid', () => {
    const forgedTitle = propertyRow(version, { time: 900, values: ['Forged'] })

    it.each([
      // Recorded at the same second, so the indexer's order puts the genuine row first.
      ['other data', { ...title, data: forgedTitle.data, time: 900 }],
      ['another schema', { ...title, schemaDefinition: 'string subtitle' }],
    ])('fails attestations and uses neither, for %s', async (_what, second) => {
      for (const data of [{ title: 'Forged', subtitle: 'Hello' }, { title: 'Hello' }]) {
        const result = await run(record(data), { rows: [...ROWS, second] })
        expect(result.attestations.status).toBe('failed')
        expect(item(result, 'attestations', 'title')?.status ?? 'failed').toBe('failed')
        expect(result.values.items?.filter((i) => i.uid === title.id).map((i) => i.status)).not.toContain('passed')
        expect(result.values.status).not.toBe('passed')
      }
    })
  })

  describe('a reference back up', () => {
    const author = seedRow({ definition: 'bytes32 identity', time: 100 })
    const authorVersion = versionRow(author, { time: 110 })
    const name = propertyRow(authorVersion, { definition: 'string name', values: ['Ada'], time: 120 })
    const link = propertyRow(version, { definition: 'bytes32 author_id', values: [author.id], time: 120 })
    const favorite = propertyRow(authorVersion, { definition: 'bytes32 favorite_id', values: [seed.id], time: 120 })
    const rows = [...ROWS, link, author, authorVersion, name, favorite]
    const nested = (back: Record<string, unknown>) =>
      record({ author: { seedUid: author.id, name: 'Ada', favorite: back } })

    it('compares the fields of the object', async () => {
      const passed = await run(nested({ seedUid: seed.id, title: 'Hello' }), { rows })
      expect(passed.related.author!.related.favorite!.values.status).toBe('passed')
      const forged = await run(nested({ seedUid: seed.id, title: 'Evil' }), { rows })
      expect(forged.related.author!.related.favorite!.values.status).toBe('failed')
    })

    it('leaves the reference not_checked when nothing in the object can be compared', async () => {
      const result = await run(nested({ seedUid: seed.id }), { rows })
      expect(item(result.related.author!, 'values', 'favorite')?.status).toBe('not_checked')
    })
  })

  describe('a storage seed checked directly', () => {
    const image = dataItem(utf8('image bytes'), { tags: [{ name: 'Content-Type', value: 'image/png' }] })
    const stored = storageSeed('image', image.txId)
    const direct = (data: Record<string, unknown> = {}): SeedRecordLike => ({
      seedUid: stored.seed.id,
      versionUid: stored.version.id,
      schemaName: 'image',
      data: { seedUid: stored.seed.id, storage_transaction_id: image.txId, ...data },
    })
    const setup = { rows: stored.rows, items: [image] }

    it('fetches and checks its content', async () => {
      const { fetch, calls } = world(setup)
      const result = await verifySeed(direct(), { easEndpoint: ENDPOINT, gateways: [GATEWAY], fetch, asOf: 1000 })
      expect(statuses(result)).toEqual(PASSED)
      expect(item(result, 'storage', 'storage_transaction_id')?.status).toBe('passed')
      expect(calls).toContain(`${GATEWAY}/raw/${image.txId}`)
    })

    it('does not pass storage when the content cannot be had', async () => {
      const result = await run(direct(), { ...setup, items: [] })
      expect(result.storage.status).toBe('not_checked')
    })

    it('compares a body the record holds', async () => {
      const subject: SeedRecordLike = {
        seedUid: html.seed.id,
        versionUid: html.version.id,
        schemaName: 'html',
        data: { storage_transaction_id: post.txId, html: BODY },
      }
      const passed = await run(subject)
      expect(item(passed, 'values', 'html')?.status).toBe('passed')
      const forged = await run({ ...subject, data: { ...subject.data, html: '<p>forged</p>' } })
      expect(item(forged, 'values', 'html')?.status).toBe('failed')
      const given = await run(subject, {}, { asOf: 1000, bodies: { storage_transaction_id: utf8(BODY) } })
      expect(statuses(given)).toEqual(PASSED)
    })

    it('passes a body an earlier id named, as outdated, without asOf', async () => {
      const edited = dataItem(utf8('<p>Edited</p>'))
      const patch = propertyRow(html.version, {
        definition: 'string storage_transaction_id',
        values: [edited.txId],
        time: 500,
      })
      const subject: SeedRecordLike = {
        seedUid: html.seed.id,
        versionUid: html.version.id,
        schemaName: 'html',
        data: { html: BODY },
      }
      const result = await run(subject, { rows: [...html.rows, patch], items: [post, edited] }, {})
      expect(item(result, 'values', 'html')).toMatchObject({ status: 'passed', uid: html.property.id })
      expect(statuses(result)).toEqual({ ...PASSED, currency: 'failed' })
      expect(result.currency.changed).toEqual(['html'])
    })

    it('accepts an earlier arweaveUrl as outdated, with the attestation it matched', async () => {
      const edited = dataItem(utf8('new bytes'))
      const patch = propertyRow(stored.version, {
        definition: 'string storage_transaction_id',
        values: [edited.txId],
        time: 500,
      })
      const subject = direct({ arweaveUrl: `${GATEWAY}/raw/${image.txId}` })
      const result = await run(subject, { rows: [...stored.rows, patch], items: [image, edited] }, {})
      expect(item(result, 'values', 'arweaveUrl')).toMatchObject({ status: 'passed', uid: stored.property.id })
      expect(statuses(result)).toEqual({ ...PASSED, currency: 'failed' })
    })
  })

  describe('one earlier Version', () => {
    const summary = propertyRow(version, { definition: 'string summary', values: ['Old summary'], time: 120 })
    const newer = versionRow(seed, { time: 600 })
    const newTitle = propertyRow(newer, { time: 610, values: ['New'] })
    const newSummary = propertyRow(newer, { definition: 'string summary', values: ['New summary'], time: 610 })
    const newBody = propertyRow(newer, { definition: 'bytes32 html', values: [html.seed.id], time: 610 })
    const rows = [...ROWS, summary, newer, newTitle, newSummary, newBody]
    const named = (data: Record<string, unknown>) =>
      record({ versionUid: newer.id, summary: 'Old summary', ...data }, { versionUid: newer.id })

    it('passes a record that holds every value of it, as outdated', async () => {
      const result = await run(named({}), { rows }, {})
      expect(statuses(result)).toEqual({ ...PASSED, currency: 'failed' })
      expect(result.currency.changed).toEqual(['title', 'summary'])
    })

    it('fails a record that mixes two Versions', async () => {
      const result = await run(named({ summary: 'New summary' }), { rows }, {})
      expect(item(result, 'values', 'title')?.status).toBe('failed')
      expect(item(result, 'values', 'summary')?.status).toBe('passed')
    })

    it('fails revocation when the Version it matches was revoked', async () => {
      const revoked = versionRow(seed, { time: 110, revocationTime: 2000 })
      const moved = [title, body, summary].map((row) =>
        propertyRow(revoked, {
          definition: row.schemaDefinition,
          values: [row === title ? 'Hello' : row === body ? html.seed.id : 'Old summary'],
          time: 120,
        }),
      )
      const all = [seed, revoked, ...moved, ...html.rows, newer, newTitle, newSummary, newBody]
      const result = await run(named({}), { rows: all }, {})
      expect(result.values.status).toBe('passed')
      expect(item(result, 'revocation', 'version')?.status).toBe('not_checked')
      expect(result.revocation.status).toBe('failed')
    })

    it('does not fail a value when the earlier Version cannot be read', async () => {
      const result = await run(named({}), { rows, easDown: ({ variables }) => variables.where.refUID?.in[0] === version.id }, {})
      expect(item(result, 'values', 'title')?.status).toBe('not_checked')
    })

    it('has no fallback with asOf', async () => {
      const result = await run(named({}), { rows }, { asOf: 1000 })
      expect(result.values.status).toBe('failed')
    })

    it('does not let two spellings of a key come from two Versions of a storage seed', async () => {
      const edited = dataItem(utf8('<p>Edited</p>'))
      const next = versionRow(html.seed, { time: 500 })
      const tx = propertyRow(next, { definition: 'string storage_transaction_id', values: [edited.txId], time: 510 })
      const cover = propertyRow(version, { definition: 'bytes32 lead_html', values: [html.seed.id], time: 120 })
      const subject = record({
        lead_html: `${GATEWAY}/raw/${post.txId}`,
        leadHtml: `${GATEWAY}/raw/${edited.txId}`,
      })
      const result = await run(subject, { rows: [...ROWS, cover, next, tx], items: [post, edited] }, {})
      expect(item(result, 'values', 'lead_html')?.status).toBe('failed')
      expect(item(result, 'values', 'leadHtml')?.status).toBe('passed')
      expect(result.storage.items?.filter((i) => i.key === 'lead_html')).toHaveLength(1)
    })
  })

  it('fails a value first attested after asOf', async () => {
    const added = propertyRow(version, { definition: 'string subtitle', values: ['Later'], time: 500 })
    const result = await run(record({ subtitle: 'Later' }), { rows: [...ROWS, added] }, { asOf: 200 })
    expect(item(result, 'values', 'subtitle')).toMatchObject({ status: 'failed', detail: 'not attested at asOf' })
  })

  it('does not run values on a record with only encrypted content to compare', async () => {
    const envelope = dataItem(utf8('seed-private/v1\n…'), {
      tags: [{ name: 'Seed-Encryption', value: 'seed-private/v1' }],
    })
    const stored = storageSeed('html', envelope.txId)
    const only = propertyRow(version, { definition: 'bytes32 html', values: [stored.seed.id], time: 120 })
    const subject = { ...record(), data: { html: BODY } }
    const result = await run(subject, { rows: [seed, version, only, ...stored.rows], items: [envelope] })
    expect(result.values.status).toBe('not_checked')
  })

  describe('a legacy bytes32 id in a URL', () => {
    const word = `0x${Buffer.from(post.txId, 'base64url').toString('hex')}`
    const stored = storageSeed('html', post.txId)
    const property = propertyRow(stored.version, {
      definition: 'bytes32 storage_transaction_id',
      values: [word],
      time: 120,
    })
    const link = propertyRow(version, { definition: 'bytes32 html', values: [stored.seed.id], time: 120 })
    const rows = [seed, version, title, link, stored.seed, stored.version, property]

    it('is compared with the attested word', async () => {
      expect(statuses(await run(record({ html: `${GATEWAY}/raw/${word}` }), { rows }))).toEqual(PASSED)
      const other = await run(record({ html: `${GATEWAY}/raw/0x${'ab'.repeat(32)}` }), { rows })
      expect(other.values.status).toBe('failed')
    })
  })

  it('does not fail a recent attestation the RPC node lacks', async () => {
    const now = Math.floor(Date.now() / 1000)
    const fresh = propertyRow(version, { time: now - 60, values: ['Hello'] })
    const result = await run(
      record(),
      { rows: [seed, version, fresh, body, ...html.rows], rpc: { missing: [fresh.id] } },
      { asOf: now + 60, rpcUrl: RPC },
    )
    expect(item(result, 'attestations', 'title')).toMatchObject({
      status: 'not_checked',
      detail: 'not on chain yet (the RPC node may lag)',
    })
    expect(result.attestations.status).toBe('not_checked')
    expect(result.revocation.status).toBe('not_checked')
  })

  it('reads each data item once for two fields that share it', async () => {
    const other = propertyRow(version, { definition: 'bytes32 summary_html', values: [html.seed.id], time: 120 })
    const { fetch, calls } = world({ rows: [...ROWS, other] })
    const subject = record({ summary_html: BODY, summaryHtml: BODY })
    const result = await verifySeed(subject, { easEndpoint: ENDPOINT, gateways: [GATEWAY], fetch, asOf: 1000 })
    expect(statuses(result)).toEqual(PASSED)
    // The body shown checks itself against the header, so that is the one request.
    expect(calls.filter((url) => url.startsWith(GATEWAY))).toHaveLength(1)
    expect(result.storage.items?.map((i) => i.key)).toEqual(['html', 'summary_html'])
  })

  describe('exact values', () => {
    it('fails a string that differs only in case', async () => {
      expect((await run(record({ title: 'hello' }))).values.status).toBe('failed')
    })

    it('fails a reordered relation list', async () => {
      const [a, b] = [`0x${'aa'.repeat(32)}`, `0x${'bb'.repeat(32)}`]
      const list = propertyRow(version, { definition: 'bytes32[] author_identity_ids', values: [[a, b]], time: 120 })
      const setup = { rows: [...ROWS, list] }
      expect((await run(record({ authors: [a, b] }), setup)).values.status).toBe('passed')
      expect((await run(record({ authors: [b, a] }), setup)).values.status).toBe('failed')
    })

    it('fails a value from another Version of the seed at asOf', async () => {
      const newer = versionRow(seed, { time: 600 })
      const next = propertyRow(newer, { time: 610, values: ['New'] })
      const result = await run(record({ title: 'New' }), { rows: [...ROWS, newer, next] })
      expect(result.values.status).toBe('failed')
    })

    // Query reads schemas newest first and each replaces the last, so the older one is held.
    it('holds the value query does when one name is under two schemas', async () => {
      const text = propertyRow(version, { definition: 'string rating', values: ['five'], time: 120 })
      const number = propertyRow(version, { definition: 'uint8 rating', values: [5n], time: 130 })
      const setup = { rows: [...ROWS, text, number] }
      expect(item(await run(record({ rating: 'five' }), setup), 'values', 'rating')).toMatchObject({
        status: 'passed',
        uid: text.id,
      })
      expect((await run(record({ rating: '5' }), setup)).values.status).toBe('failed')
    })
  })

  describe('link hosts', () => {
    const evil = `https://evil.example.com/raw/${post.txId}`

    it.each([
      ['a gateway', `${GATEWAY}/raw/${post.txId}`],
      ['a link base', `${APP}/raw/${post.txId}`],
      ['ar://', `ar://${post.txId}`],
    ])('counts a URL on %s', async (_what, url) => {
      expect(statuses(await run(record({ html: url }), {}, { asOf: 1000, linkBases: [APP] }))).toEqual(PASSED)
    })

    it('fails a URL on any other host, or outside a link base path', async () => {
      for (const url of [evil, `https://app.example.test/raw/${post.txId}`]) {
        const result = await run(record({ html: url }), {}, { asOf: 1000, linkBases: [APP] })
        expect(item(result, 'values', 'html')).toMatchObject({
          status: 'failed',
          detail: `links to ${new URL(url).host}, not a trusted gateway or linkBase`,
        })
      }
    })

    it('fails an arweaveUrl on another host', async () => {
      const stored = storageSeed('image', post.txId)
      const subject: SeedRecordLike = {
        seedUid: stored.seed.id,
        versionUid: stored.version.id,
        schemaName: 'image',
        data: { storage_transaction_id: post.txId, arweaveUrl: evil },
      }
      const result = await run(subject, { rows: stored.rows })
      expect(item(result, 'values', 'arweaveUrl')).toMatchObject({
        status: 'failed',
        detail: 'links to evil.example.com, not a trusted gateway or linkBase',
      })
    })
  })

  it('does not report a list the models would match as unattested', async () => {
    const uid = `0x${'aa'.repeat(32)}`
    const list = propertyRow(version, { definition: 'bytes32[] co_author_identity_ids', values: [[uid]], time: 120 })
    const result = await run(record({ co_authors: [uid], computed: 'x' }), { rows: [...ROWS, list] })
    expect(item(result, 'values', 'co_authors')).toMatchObject({
      status: 'not_checked',
      detail: 'pass models to match list relations',
    })
    expect(item(result, 'values', 'computed')?.status).toBe('unattested')
    expect(result.values.status).toBe('not_checked')
  })
})

describe('an earlier Version with encrypted content', () => {
  const envelope = dataItem(utf8('seed-private/v1\n…'), {
    tags: [{ name: 'Seed-Encryption', value: 'seed-private/v1' }],
  })
  const secret = storageSeed('html', envelope.txId)
  const parent = seedRow({ definition: 'bytes32 comment', time: 100 })
  const parentVersion = versionRow(parent, { time: 110 })
  const about = propertyRow(parentVersion, { definition: 'bytes32 post_id', values: [seed.id], time: 120 })
  const link = propertyRow(version, { definition: 'bytes32 html', values: [secret.seed.id], time: 120 })
  const summary = propertyRow(version, { definition: 'string summary', values: ['Short'], time: 120 })
  const newer = versionRow(seed, { time: 600 })
  const edited = [
    newer,
    propertyRow(newer, { time: 610, values: ['New'] }),
    propertyRow(newer, { definition: 'string summary', values: ['Short'], time: 610 }),
    propertyRow(newer, { definition: 'bytes32 html', values: [secret.seed.id], time: 610 }),
  ]
  const rows = [parent, parentVersion, about, seed, version, title, link, summary, ...secret.rows, ...edited]
  const subject: SeedRecordLike = {
    seedUid: parent.id,
    versionUid: parentVersion.id,
    schemaName: 'comment',
    data: { post: { seedUid: seed.id, title: 'Hello', summary: 'Short', html: 'decrypted text' } },
  }

  it('passes the values of a related post read before a title edit, as outdated', async () => {
    const result = await run(subject, { rows, items: [envelope] }, {})
    const related = result.related.post!
    expect(item(related, 'values', 'title')).toMatchObject({ status: 'passed', uid: title.id })
    expect(related.values.status).toBe('passed')
    expect(related.currency.status).toBe('failed')
  })

  it('does not fail a value when a value of the earlier Version cannot be checked', async () => {
    const unsound = rows.map((row) => (row === summary ? { ...row, time: 121, timeCreated: 121 } : row))
    const result = await run(subject, { rows: unsound, items: [envelope] }, {})
    expect(item(result.related.post!, 'values', 'title')?.status).toBe('not_checked')
  })
})

describe('a relation patched to another storage seed, without asOf', () => {
  const one = dataItem(utf8('<p>old</p>'))
  const two = dataItem(utf8('<p>new</p>'))
  const before = storageSeed('html', one.txId)
  const after = storageSeed('html', two.txId, { time: 200 })
  const first = propertyRow(version, { definition: 'bytes32 html', values: [before.seed.id], time: 120 })
  const second = propertyRow(version, { definition: 'bytes32 html', values: [after.seed.id], time: 300 })
  const rows = [seed, version, first, second, ...before.rows, ...after.rows]
  const subject: SeedRecordLike = { ...record(), data: { seedUid: seed.id, html: '<p>old</p>' } }

  it('is outdated when both bodies can be read', async () => {
    const result = await run(subject, { rows, items: [one, two] }, {})
    expect(item(result, 'values', 'html')).toMatchObject({ status: 'passed', uid: first.id })
    expect(seedVerificationState(result).state).toBe('outdated')
  })

  it.each([
    ['no gateway has the earlier body', { items: [two] }],
    [
      'the earlier storage seed cannot be read',
      {
        items: [one, two],
        easDown: ({ variables }: { variables: any }) =>
          (variables.where.id ?? variables.where.refUID).in.includes(before.seed.id),
      },
    ],
  ])('is unverifiable, not altered, when %s', async (_, world) => {
    const result = await run(subject, { rows, ...world }, {})
    const html = item(result, 'values', 'html')!
    expect(html.status).toBe('not_checked')
    expect(html.detail).toMatch(/^an earlier attestation may hold this value: ./)
    expect(seedVerificationState(result).state).toBe('unverifiable')
  })
})

describe('related objects', () => {
  const author = seedRow({ definition: 'bytes32 identity', time: 100, attester: OTHER })
  const authorVersion = versionRow(author, { time: 110, attester: OTHER })
  const name = propertyRow(authorVersion, { definition: 'string name', values: ['Ada'], time: 120, attester: OTHER })
  const writer = propertyRow(version, { definition: 'bytes32 author_id', values: [author.id], time: 120 })
  const editor = propertyRow(version, { definition: 'bytes32 editor_id', values: [author.id], time: 120 })
  const rows = [...ROWS, writer, editor, author, authorVersion, name]

  it('lists a related seed under every key that holds it', async () => {
    const nested = { seedUid: author.id, name: 'Ada' }
    const result = await run(record({ author: nested, editor: { ...nested } }), { rows })
    expect(Object.keys(result.related).sort()).toEqual(['author', 'editor'])
    expect(result.related.editor).toBe(result.related.author)
  })

  it('passes a related seed with nothing to compare, as its Version was checked', async () => {
    const result = await run(record({ author: { seedUid: author.id } }), { rows })
    expect(result.related.author!.values).toMatchObject({ status: 'passed', detail: 'the Version was checked' })
    expect(seedVerificationState(result).state).toBe('verified')
  })
})

it("matches List relations with the Seed schema's model, whatever schemaName the record holds", async () => {
  const uid = `0x${'ab'.repeat(32)}`
  const lists = ['bytes32[] author_identity_ids', 'bytes32[] author_bio_identity_ids'].map((definition, i) =>
    propertyRow(version, { definition, values: [[i === 0 ? uid : `0x${'cd'.repeat(32)}`]], time: 120 }),
  )
  const models = {
    Post: {
      properties: { authors: { type: 'List', ref: 'Identity' }, authorBios: { type: 'List', ref: 'Identity' } },
    },
    Page: { properties: { authors: { type: 'List', ref: 'BioIdentity' } } },
  }
  const subject = { ...record({ authors: [uid] }), schemaName: 'page' }
  const result = await run(subject, { rows: [...ROWS, ...lists] }, { asOf: 1000, models })
  expect(item(result, 'values', 'authors')?.status).toBe('passed')
})

describe('default gateways', () => {
  it('are the default gateways of @seedprotocol/arweave', () => {
    expect(DEFAULT_GATEWAYS).toEqual(DEFAULT_ARWEAVE_GATEWAYS.map((host) => `https://${host}`))
  })

  it.each([...DEFAULT_ARWEAVE_GATEWAYS])('trusts a URL on %s', async (host) => {
    const { fetch } = world({ gateways: { [`https://${host}`]: { items: [post] } } })
    const subject = record({ html: `https://${host}/raw/${post.txId}` })
    const result = await verifySeed(subject, { easEndpoint: ENDPOINT, fetch, asOf: 1000 })
    expect(statuses(result)).toEqual(PASSED)
  })

  it('trusts an Html link re-hosted onto one', async () => {
    const { fetch } = world({ gateways: { 'https://arweave.net': { items: [post] } } })
    const subject = record({ html: BODY.replace('https://arweave.net/', 'https://zigza.xyz/') })
    const result = await verifySeed(subject, { easEndpoint: ENDPOINT, fetch, asOf: 1000 })
    expect(statuses(result)).toEqual(PASSED)
  })
})

describe('a URL the record holds', () => {
  const evil = `https://evil.example/raw/${post.txId}`
  const phish = 'https://evil.example/phish'
  const bodies = { html: BODY }
  const direct = (value: string): SeedRecordLike => ({
    seedUid: html.seed.id,
    versionUid: html.version.id,
    schemaName: 'html',
    data: { storage_transaction_id: post.txId, html: value },
  })

  it.each([evil, phish, `${GATEWAY}/raw/${'z'.repeat(43)}`])('is checked beside a given body: %s', async (url) => {
    const result = await run(record({ html: url }), {}, { asOf: 1000, bodies })
    expect(item(result, 'values', 'html')?.status).toBe('failed')
    const own = await run(direct(url), {}, { asOf: 1000, bodies })
    expect(item(own, 'values', 'html')?.status).toBe('failed')
  })

  it.each([evil, phish])('is checked beside a body when no transaction id can be had: %s', async (url) => {
    const stored = storageSeed('html', 'not an id')
    const link = propertyRow(version, { definition: 'bytes32 html', values: [stored.seed.id], time: 120 })
    const setup = { rows: [seed, version, title, link, ...stored.rows] }
    const result = await run(record({ html: url }), setup, { asOf: 1000, bodies })
    expect(item(result, 'values', 'html')?.status).toBe('failed')
  })

  it('passes beside a given body when it is a trusted link to it', async () => {
    const url = `${GATEWAY}/raw/${post.txId}`
    expect(statuses(await run(record({ html: url }), {}, { asOf: 1000, bodies }))).toEqual(PASSED)
    expect(statuses(await run(direct(url), {}, { asOf: 1000, bodies }))).toEqual(PASSED)
  })

  it.each([phish, ` ${phish}\n`, `ar://${post.txId}/x`])('is not decrypted text: %j', async (url) => {
    const envelope = dataItem(utf8('seed-private/v1\n…'), {
      tags: [{ name: 'Seed-Encryption', value: 'seed-private/v1' }],
    })
    const stored = storageSeed('html', envelope.txId)
    const link = propertyRow(version, { definition: 'bytes32 html', values: [stored.seed.id], time: 120 })
    const setup = { rows: [seed, version, title, link, ...stored.rows], items: [envelope] }
    const result = await run(record({ html: url }), setup)
    expect(item(result, 'values', 'html')?.status).toBe('failed')
  })

  it('fails a lowercased transaction id', async () => {
    const lowered = `${GATEWAY}/raw/${post.txId.toLowerCase()}`
    const linked = await run(record({ html: lowered }))
    expect(item(linked, 'values', 'html')?.status).toBe('failed')
    const own = await run({ ...direct(BODY), data: { storage_transaction_id: post.txId, arweaveUrl: lowered } })
    expect(item(own, 'values', 'arweaveUrl')).toMatchObject({ status: 'failed', detail: 'names another transaction' })
  })
})

describe('a body given for storage_transaction_id', () => {
  it('leaves the id omitted when the record does not hold it', async () => {
    const subject: SeedRecordLike = {
      seedUid: html.seed.id,
      versionUid: html.version.id,
      schemaName: 'html',
      data: {},
    }
    const result = await run(subject, {}, { asOf: 1000, bodies: { storage_transaction_id: utf8(BODY) } })
    expect(statuses(result)).toEqual(PASSED)
    expect(result.values.items?.map((i) => i.status).sort()).toEqual(['omitted', 'passed'])
  })
})
