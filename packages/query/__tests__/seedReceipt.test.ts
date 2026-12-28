/**
 * Receipts for what a page shows: built from records query read, checked by `verifyReceipt` against
 * the same attestations, served as the indexer would.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Attestation } from '@seedprotocol/eas'
import { decodeEasData, parseReceipt } from '@seedprotocol/eas/lite'
import { seedVerificationState, verifyReceipt } from '@seedprotocol/verify'

import type { IndexerRow } from '../../verify/src/eas/indexer'
import { AUTHOR, fakeEas, propertyRow, seedRow, versionRow } from '../../verify/__tests__/fixtures/eas'
import { fakeNetwork } from '../../verify/__tests__/fixtures/network'

const fake = vi.hoisted(() => ({
  attestations: [] as Attestation[],
  /** Makes every indexer request fail. */
  failure: null as Error | null,
  /** Makes the Seed requests for these uids fail. */
  failsFor: null as ((uids: string[]) => boolean) | null,
  /** The uids of each Seed request (`getSeedsByUidsFromEas`), in order. */
  seedRequests: [] as string[][],
}))

vi.mock('../src/bootstrap.js', () => ({
  initializeQueryPlatform: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@seedprotocol/eas', async (importOriginal) => {
  const answer = async (rows: () => Attestation[], excludeRevoked = true) => {
    if (fake.failure) throw fake.failure
    return rows().filter((row) => !excludeRevoked || !row.revoked)
  }
  return {
    ...(await importOriginal<typeof import('@seedprotocol/eas')>()),
    getSeedsByUidsFromEas: ({ uids, excludeRevoked }: { uids: string[]; excludeRevoked?: boolean }) => {
      fake.seedRequests.push([...uids].sort())
      if (fake.failsFor?.(uids)) return Promise.reject(new Error('EAS indexer answered 500'))
      return answer(() => fake.attestations.filter((a) => uids.includes(a.id) && a.schema), excludeRevoked)
    },
    getItemVersionsFromEas: ({ seedUids, excludeRevoked }: { seedUids: string[]; excludeRevoked?: boolean }) =>
      answer(() => fake.attestations.filter((a) => seedUids.includes(a.refUID) && !a.schema), excludeRevoked),
    getItemPropertiesFromEas: ({ versionUids, excludeRevoked }: { versionUids: string[]; excludeRevoked?: boolean }) =>
      answer(() => fake.attestations.filter((a) => versionUids.includes(a.refUID)), excludeRevoked),
    setSchemaUidForSchemaDefinition: vi.fn(),
  }
})

import { getSeed, seedReceipt, seedReceipts, type SeedRecord } from '../src/index'

/** 2026-12-01T00:00:00Z, in unix seconds. */
const NOW = 1_796_083_200
const at = (seconds: number) => vi.setSystemTime(seconds * 1000)
const T = NOW - 10_000

const identity = (name: string, time: number) => {
  const seed = seedRow({ definition: 'bytes32 identity', time })
  const version = versionRow(seed, { time: time + 1 })
  return { seed, version, rows: [seed, version, propertyRow(version, { definition: 'string name', values: [name], time: time + 2 })] }
}

const ada = identity('Ada', T)
const grace = identity('Grace', T + 10)
const other = identity('Other', T + 20)

const html = seedRow({ definition: 'bytes32 html', time: T + 30 })
const htmlVersion = versionRow(html, { time: T + 31 })
const htmlRows = [
  html,
  htmlVersion,
  propertyRow(htmlVersion, { definition: 'string storage_transaction_id', values: ['b'.repeat(43)], time: T + 32 }),
]

const post = seedRow({ time: T + 100 })
const older = versionRow(post, { time: T + 110 })
const version = versionRow(post, { time: T + 120 })
const on = (definition: string, value: unknown, time = T + 130) =>
  propertyRow(version, { definition, values: [value], time })
const title = on('string title', 'Hello')
const postRows = [
  post,
  older,
  propertyRow(older, { values: ['Old'], time: T + 111 }),
  version,
  title,
  on('string slug', 'hello'),
  on('bool is_pinned', true),
  on('uint256 published_at', 1_766_800_000n),
  on('address payee', AUTHOR),
  on('bytes32 author_id', ada.seed.id),
  on('bytes32[] author_identity_ids', [ada.seed.id, grace.seed.id]),
  on('bytes32 html', html.id),
]

/** A second post by Grace. */
const second = seedRow({ time: T + 200 })
const secondVersion = versionRow(second, { time: T + 210 })
const secondRows = [
  second,
  secondVersion,
  propertyRow(secondVersion, { values: ['Second'], time: T + 220 }),
  propertyRow(secondVersion, { definition: 'bytes32 author_id', values: [grace.seed.id], time: T + 220 }),
]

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
const publish = (...added: IndexerRow[]) => {
  rows = [...rows, ...added]
  fake.attestations = rows.map(toAttestation)
}

const lower = (uid: string) => uid.toLowerCase()
const read = async (uid: string, relations: 'uids' | 'expand' = 'uids') =>
  (await getSeed(uid, { relations, hydrateStorage: false, cache: false }))! as SeedRecord

const verify = async (receipt: Parameters<typeof verifyReceipt>[0]) => {
  const result = await verifyReceipt(parseReceipt(receipt), { fetch: fakeEas(rows).fetch })
  return { result, state: seedVerificationState(result).state }
}

/** No gateway holds the Html body (`seedReceiptStorage.test.ts` covers bodies that are served). */
const storageLeftOut = { key: 'html', reason: `no gateway served ${'b'.repeat(43)}` }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  at(NOW)
  fake.failure = null
  fake.failsFor = null
  fake.seedRequests = []
  rows = []
  publish(...ada.rows, ...grace.rows, ...other.rows, ...htmlRows, ...postRows, ...secondRows)
  vi.stubGlobal('fetch', fakeNetwork(rows, []).fetch)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('seedReceipt', () => {
  it('claims the properties shown and the related seeds, and verifies', async () => {
    const record = await read(post.id)
    expect(record.readAt).toBe(NOW)

    const result = await seedReceipt(record, { asOf: NOW })
    expect(result.receipt).toEqual({
      v: 1,
      chainId: 11155420,
      seedUid: lower(post.id),
      versionUid: lower(version.id),
      asOf: NOW,
      properties: [
        { key: 'title', easName: 'title', uid: lower(title.id) },
        { key: 'slug', easName: 'slug', uid: expect.any(String) },
        { key: 'is_pinned', easName: 'is_pinned', uid: expect.any(String) },
        { key: 'published_at', easName: 'published_at', uid: expect.any(String) },
        { key: 'payee', easName: 'payee', uid: expect.any(String) },
      ],
      storage: [],
      related: [
        { key: 'author', seedUid: lower(ada.seed.id), versionUid: lower(ada.version.id), asOf: NOW },
        { key: 'authors[0]', seedUid: lower(ada.seed.id), versionUid: lower(ada.version.id), asOf: NOW },
        { key: 'authors[1]', seedUid: lower(grace.seed.id), versionUid: lower(grace.version.id), asOf: NOW },
      ],
    })
    expect('leftOut' in result && result.leftOut).toEqual([storageLeftOut])

    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.attestations.status).toBe('passed')
    expect(checked.values.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it('gives the same receipt for the record read with relations expanded', async () => {
    const uids = await seedReceipt(await read(post.id), { asOf: NOW })
    const expanded = await read(post.id, 'expand')
    expect(expanded.data.author).toMatchObject({ seedUid: ada.seed.id, name: 'Ada' })
    expect(await seedReceipt(expanded, { asOf: NOW })).toEqual(uids)
  })

  it('compares addresses without regard to case', async () => {
    const record = await read(post.id)
    const shown = { ...record, data: { ...record.data, payee: AUTHOR.toLowerCase() } }
    const result = await seedReceipt(shown, { asOf: NOW })
    expect(result.receipt!.properties.map((p) => p.key)).toContain('payee')
    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.values.status).toBe('passed')
    expect(state).toBe('verified')
  })

  describe('a record read before a patch', () => {
    const patch = () => publish(on('string title', 'Patched', NOW + 100))

    it('leaves the patched field out at a later asOf, and the rest verifies', async () => {
      const record = await read(post.id)
      patch()
      at(NOW + 200)

      const result = await seedReceipt(record, { asOf: NOW + 200 })
      expect('leftOut' in result && result.leftOut).toEqual([
        { key: 'title', reason: 'differs from the attestation at asOf' },
        storageLeftOut,
      ])
      expect(result.receipt!.properties.map((p) => p.key)).not.toContain('title')
      const { result: checked, state } = await verify(result.receipt!)
      expect(checked.values.status).toBe('passed')
      expect(checked.attestations.status).toBe('passed')
      expect(state).toBe('verified')
    })

    it('claims the field at the time it was read, and comes back outdated', async () => {
      const record = await read(post.id)
      patch()
      at(NOW + 200)

      const result = await seedReceipt(record, { asOf: NOW })
      expect(result.receipt!.properties[0]).toEqual({ key: 'title', easName: 'title', uid: lower(title.id) })
      const { result: checked, state } = await verify(result.receipt!)
      expect(checked.values.status).toBe('passed')
      expect(checked.currency.status).toBe('failed')
      expect(state).toBe('outdated')
    })

    it("takes the record's readAt when no asOf is given", async () => {
      const record = await read(post.id)
      patch()
      at(NOW + 200)

      const result = await seedReceipt(record, {})
      expect(result.receipt!.asOf).toBe(NOW)
      expect(result.receipt!.properties[0]).toEqual({ key: 'title', easName: 'title', uid: lower(title.id) })
      const { result: checked, state } = await verify(result.receipt!)
      expect(checked.currency.status).toBe('failed')
      expect(state).toBe('outdated')
    })
  })

  it('gives a reason, without throwing, for a seed the indexer has no Seed for at asOf', async () => {
    const record = await read(post.id)
    expect(await seedReceipt(record, { asOf: T + 50 })).toEqual({
      receipt: null,
      reason: `the EAS indexer has no Seed ${lower(post.id)} at ${T + 50}`,
    })
  })

  it('gives a reason naming the indexer when it fails', async () => {
    const record = await read(post.id)
    fake.failure = new Error('EAS indexer answered 500')
    expect(await seedReceipt(record, { asOf: NOW })).toEqual({
      receipt: null,
      reason: "couldn't read the EAS indexer: EAS indexer answered 500",
    })
  })

  it('keeps the properties and leaves the relations out when reading the related seeds fails', async () => {
    const record = await read(post.id)
    fake.failsFor = (uids) => uids.includes(ada.seed.id)
    const result = await seedReceipt(record, { asOf: NOW })
    const reason = "couldn't read the EAS indexer: EAS indexer answered 500"
    expect('leftOut' in result && result.leftOut).toEqual([
      { key: 'author', reason },
      { key: 'authors', reason },
      { key: 'html', reason },
    ])
    expect(result.receipt!.properties.map((p) => p.key)).toEqual(['title', 'slug', 'is_pinned', 'published_at', 'payee'])
    expect(result.receipt!.related).toEqual([])
    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.attestations.status).toBe('passed')
    expect(checked.values.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it('leaves out a relation whose target the indexer has no Seed for, and the rest verifies', async () => {
    const missing = `0x${'ab'.repeat(32)}`
    const orphan = seedRow({ time: T + 300 })
    const orphanVersion = versionRow(orphan, { time: T + 301 })
    const orphanTitle = propertyRow(orphanVersion, { values: ['Orphan'], time: T + 302 })
    publish(
      orphan,
      orphanVersion,
      orphanTitle,
      propertyRow(orphanVersion, { definition: 'bytes32 author_id', values: [missing], time: T + 302 }),
    )

    const result = await seedReceipt(await read(orphan.id), { asOf: NOW })
    expect('leftOut' in result && result.leftOut).toEqual([
      { key: 'author', reason: `the EAS indexer has no Seed ${missing} at ${NOW}` },
    ])
    expect(result.receipt!.properties).toEqual([{ key: 'title', easName: 'title', uid: lower(orphanTitle.id) }])
    expect(result.receipt!.related).toEqual([])
    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.attestations.status).toBe('passed')
    expect(checked.values.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it("gives a reason for a Version that wasn't the Seed's at asOf", async () => {
    const record = await read(post.id)
    const shown = { ...record, versionUid: older.id }
    expect(await seedReceipt(shown, { asOf: NOW })).toEqual({
      receipt: null,
      reason: `Version ${lower(older.id)} was not the Seed's Version at ${NOW}`,
    })
  })

  it('keys a list entry by its attested position when the page shows part of the list', async () => {
    const record = await read(post.id)
    const shown = { ...record, data: { ...record.data, authors: [grace.seed.id] } }
    const result = await seedReceipt(shown, { asOf: NOW })
    expect(result.receipt!.related.filter((r) => r.key.startsWith('authors'))).toEqual([
      { key: 'authors[1]', seedUid: lower(grace.seed.id), versionUid: lower(grace.version.id), asOf: NOW },
    ])
    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.values.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it('keys list entries by attested position when the page sorts them', async () => {
    const record = await read(post.id, 'expand')
    const authors = record.data.authors as unknown[]
    const shown = { ...record, data: { ...record.data, authors: [...authors].reverse() } }
    const result = await seedReceipt(shown, { asOf: NOW })
    expect(result.receipt!.related.filter((r) => r.key.startsWith('authors')).map((r) => r.key)).toEqual([
      'authors[0]',
      'authors[1]',
    ])
    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.values.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it('leaves out a related seed the attestation does not name', async () => {
    const record = await read(post.id)
    const shown = { ...record, data: { ...record.data, authors: [other.seed.id] } }
    const result = await seedReceipt(shown, { asOf: NOW })
    expect('leftOut' in result && result.leftOut).toEqual([
      { key: 'authors', reason: 'differs from the attestation at asOf' },
      storageLeftOut,
    ])
    expect(result.receipt!.related.map((r) => r.key)).toEqual(['author'])
    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.values.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it('keeps the matched entries of a list when one names a seed the attestation does not', async () => {
    const record = await read(post.id, 'expand')
    const [, graceShown] = record.data.authors as unknown[]
    const shown = { ...record, data: { ...record.data, authors: [graceShown, other.seed.id, { name: 'No uid' }] } }
    const result = await seedReceipt(shown, { asOf: NOW })
    expect('leftOut' in result && result.leftOut).toEqual([
      { key: 'authors', reason: 'differs from the attestation at asOf' },
      storageLeftOut,
    ])
    expect(result.receipt!.related.filter((r) => r.key.startsWith('authors'))).toEqual([
      { key: 'authors[1]', seedUid: lower(grace.seed.id), versionUid: lower(grace.version.id), asOf: NOW },
    ])
    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.values.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it('claims a bool[] property shown as the record holds it, and verifies', async () => {
    const flagged = seedRow({ time: T + 300 })
    const flaggedVersion = versionRow(flagged, { time: T + 301 })
    const flags = propertyRow(flaggedVersion, { definition: 'bool[] flags', values: [[true, false]], time: T + 302 })
    publish(flagged, flaggedVersion, flags)

    const record = await read(flagged.id)
    expect(record.data.flags).toBe('[true,false]')
    const result = await seedReceipt(record, { asOf: NOW })
    expect(result.receipt!.properties).toEqual([{ key: 'flags', easName: 'flags', uid: lower(flags.id) }])
    expect('leftOut' in result && result.leftOut).toEqual([])
    const { result: checked, state } = await verify(result.receipt!)
    expect(checked.values.status).toBe('passed')
    expect(state).toBe('verified')
  })

  it.each(['winner first', 'winner last'])(
    'shows and claims the attestation with the lesser time when timeCreated ties, indexer order %s',
    async (order) => {
      const tied = seedRow({ time: T + 400 })
      const tiedVersion = versionRow(tied, { time: T + 401 })
      const made = T + 410
      // The attestation with the lesser `time` has the greater uid, so uid order alone picks the other.
      const first = propertyRow(tiedVersion, { values: ['First'], time: T + 402, timeCreated: made })
      let second = first
      for (let later = T + 403; lower(first.id) <= lower(second.id); later++) {
        // The same key under another schema: assembly keeps one attestation per schema.
        second = propertyRow(tiedVersion, { definition: 'uint256 title', values: [7n], time: later, timeCreated: made })
      }
      // The fake indexer returns properties in the order they were published.
      publish(tied, tiedVersion, ...(order === 'winner first' ? [first, second] : [second, first]))

      const record = await read(tied.id)
      expect(record.data.title).toBe('First')
      const result = await seedReceipt(record, { asOf: NOW })
      expect(result.receipt!.properties).toEqual([{ key: 'title', easName: 'title', uid: lower(first.id) }])
      expect('leftOut' in result && result.leftOut).toEqual([])
      const { result: checked, state } = await verify(result.receipt!)
      expect(checked.values.status).toBe('passed')
      expect(state).toBe('verified')
    },
  )

  it('leaves out an expanded related seed that shows another Version', async () => {
    const record = await read(post.id, 'expand')
    const [adaShown, graceShown] = record.data.authors as Array<Record<string, unknown>>
    // Query's expanded objects carry no versionUid; a page may add one from its own read.
    const authors = [
      { ...adaShown, versionUid: other.version.id },
      { ...graceShown, versionUid: grace.version.id.toUpperCase().replace('0X', '0x') },
    ]
    const shown = { ...record, data: { ...record.data, authors } }
    const result = await seedReceipt(shown, { asOf: NOW })
    expect('leftOut' in result && result.leftOut).toEqual([
      { key: 'authors', reason: 'differs from the attestation at asOf' },
      storageLeftOut,
    ])
    expect(result.receipt!.related.filter((r) => r.key.startsWith('authors'))).toEqual([
      { key: 'authors[1]', seedUid: lower(grace.seed.id), versionUid: lower(grace.version.id), asOf: NOW },
    ])
    const { state } = await verify(result.receipt!)
    expect(state).toBe('verified')
  })

  it('leaves out an empty list shown for an attested list', async () => {
    const record = await read(post.id)
    const result = await seedReceipt({ ...record, data: { ...record.data, authors: [] } }, { asOf: NOW })
    expect('leftOut' in result && result.leftOut).toEqual([
      { key: 'authors', reason: 'differs from the attestation at asOf' },
      storageLeftOut,
    ])
    expect(result.receipt!.related.map((r) => r.key)).toEqual(['author'])
  })

  it('throws RangeError for an asOf that is not unix seconds', async () => {
    const record = await read(post.id)
    await expect(seedReceipt(record, { asOf: Number.NaN })).rejects.toThrow(RangeError)
  })

  it('throws TypeError naming the seed when there is no asOf and no readAt', async () => {
    const { readAt: _, ...record } = await read(post.id)
    await expect(seedReceipt(record, {})).rejects.toThrow(TypeError)
    await expect(seedReceipt(record, {})).rejects.toThrow(lower(post.id))
  })
})

describe('seedReceipts', () => {
  it('reads the seeds in one request and every relation target in one more', async () => {
    const records = [await read(post.id), await read(second.id)]
    fake.seedRequests = []

    const results = await seedReceipts(records, {})
    expect(results.map((r) => r.receipt?.seedUid)).toEqual([lower(post.id), lower(second.id)])
    expect(fake.seedRequests).toEqual([
      [post.id, second.id].sort(),
      [ada.seed.id, grace.seed.id, html.id].sort(),
    ])
    for (const result of results) {
      const { result: checked, state } = await verify(result.receipt!)
      expect(checked.values.status).toBe('passed')
      expect(state).toBe('verified')
    }
  })

  it('reads once per asOf for records read at different times', async () => {
    const first = await read(post.id)
    at(NOW + 60)
    const later = await read(second.id)
    expect(later.readAt).toBe(NOW + 60)
    fake.seedRequests = []

    const results = await seedReceipts([first, later], {})
    expect(results.map((r) => r.receipt?.asOf)).toEqual([NOW, NOW + 60])
    expect(fake.seedRequests).toHaveLength(4)
    expect(fake.seedRequests).toEqual(
      expect.arrayContaining([[post.id], [second.id], [ada.seed.id, grace.seed.id, html.id].sort(), [grace.seed.id]]),
    )
  })

  it('gives every record of the read a reason when the indexer fails', async () => {
    const records = [await read(post.id), await read(second.id)]
    fake.failure = new Error('EAS indexer answered 500')
    const reason = "couldn't read the EAS indexer: EAS indexer answered 500"
    expect(await seedReceipts(records, {})).toEqual([
      { receipt: null, reason },
      { receipt: null, reason },
    ])
  })
})
