import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Attestation } from '@seedprotocol/eas'

const fake = vi.hoisted(() => ({
  seeds: [] as Attestation[],
  versions: [] as Attestation[],
  properties: [] as Attestation[],
  changes: [] as Array<{ id: string; refUID: string; timeCreated: number; revocationTime: number }>,
  /** Runs on every request, so a test can move the clock while a read is under way. */
  onRequest: () => {},
}))

vi.mock('../src/bootstrap.js', () => ({
  initializeQueryPlatform: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@seedprotocol/eas', async (importOriginal) => {
  const answer = <T>(value: T): Promise<T> => {
    fake.onRequest()
    return Promise.resolve(value)
  }
  return {
    ...(await importOriginal<typeof import('@seedprotocol/eas')>()),
    getSeedsByUidsFromEas: ({ uids }: { uids: string[] }) => answer(fake.seeds.filter((s) => uids.includes(s.id))),
    getSeedsBySchemaName: () => answer(fake.seeds.filter((s) => s.schema!.schemaNames![0]!.name === 'post')),
    getItemVersionsFromEas: ({ seedUids }: { seedUids: string[] }) =>
      answer(fake.versions.filter((v) => seedUids.includes(v.refUID))),
    getItemPropertiesFromEas: ({ versionUids }: { versionUids: string[] }) =>
      answer(fake.properties.filter((p) => versionUids.includes(p.refUID))),
    getAttestationChangesSince: () => answer(fake.changes),
    setSchemaUidForSchemaDefinition: vi.fn(),
    // The month listing builds its own request.
    EasClient: {
      getEasClient: () => ({
        request: () => answer({ itemSeeds: fake.seeds.filter((s) => s.schema!.schemaNames![0]!.name === 'post') }),
      }),
    },
  }
})

import { getSeed, getSeedAttestations, getSeeds, queryBySchema, queryBySchemaForMonth } from '../src/api'
import { assembleSeeds } from '../src/assembleSeeds'
import { getQueryCacheManager, resetQueryCacheManager, buildAssembleOptionsKey } from '../src/cache/index'
import { configurePersistentCacheFactory } from '../src/cache/CacheManager'
import { FileCache } from '../src/cache/FileCache'
import { clearLocalQuerySource, registerLocalQuerySource } from '../src/source/registry'
import type { QueryDataSource } from '../src/source/types'

const uid = (byte: string) => `0x${byte.repeat(32)}`
const POST = uid('11')
const VERSION = uid('12')
const AUTHOR = uid('21')
const AUTHOR_VERSION = uid('22')
const OTHER_POST = uid('31')
const OTHER_VERSION = uid('32')
const ATTESTER = '0x' + '1'.repeat(40)

const attestation = (id: string, refUID: string, extra: Partial<Attestation> = {}): Attestation =>
  ({
    id,
    refUID,
    attester: ATTESTER,
    schemaId: uid('99'),
    timeCreated: 100,
    revoked: false,
    revocationTime: 0,
    decodedDataJson: '',
    ...extra,
  }) as Attestation

const seed = (id: string, schemaName: string) =>
  attestation(id, uid('00'), { schema: { schemaNames: [{ name: schemaName }] } } as Partial<Attestation>)

const property = (id: string, version: string, name: string, value: string, type = 'string') =>
  attestation(id, version, {
    schemaId: id,
    decodedDataJson: JSON.stringify([{ value: { name, type, value } }]),
  })

/** 2026-12-01T00:00:00Z, in unix seconds. */
const NOW = 1_796_083_200
const at = (seconds: number) => vi.setSystemTime(seconds * 1000)

/** No cache, no storage bodies. */
const plain = { cache: false, hydrateStorage: false }

const localSource = (): QueryDataSource => ({
  kind: 'local',
  getSeedByUid: async (id) => fake.seeds.find((s) => s.id === id) ?? null,
  getSeedsByUids: async (ids) => fake.seeds.filter((s) => ids.includes(s.id)),
  listSeedsBySchemaName: async () => fake.seeds.filter((s) => s.id === POST),
  listSeedsBySchemaNameForMonth: async () => [],
  getVersionsForSeed: async (id) => fake.versions.filter((v) => v.refUID === id),
  getVersionsForSeeds: async (ids) => fake.versions.filter((v) => ids.includes(v.refUID)),
  getPropertiesForVersionUids: async (ids) => fake.properties.filter((p) => ids.includes(p.refUID)),
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  at(NOW)
  fake.seeds = [seed(POST, 'post'), seed(AUTHOR, 'identity')]
  fake.versions = [attestation(VERSION, POST), attestation(AUTHOR_VERSION, AUTHOR)]
  fake.properties = [
    property(uid('41'), VERSION, 'title', 'Title'),
    property(uid('42'), VERSION, 'author_id', AUTHOR, 'bytes32'),
    property(uid('43'), AUTHOR_VERSION, 'name', 'Ada'),
  ]
  fake.changes = []
  // Every request takes a second.
  fake.onRequest = () => vi.setSystemTime(Date.now() + 1000)
  process.env.CACHE_ENABLED = 'false'
  resetQueryCacheManager()
})

afterEach(() => {
  vi.useRealTimers()
  clearLocalQuerySource()
  resetQueryCacheManager()
  delete process.env.CACHE_ENABLED
  delete process.env.CACHE_DIR
})

describe('readAt on a remote read', () => {
  it('is the local time before the first EAS request', async () => {
    const record = (await getSeed(POST, plain))!
    expect(record.readAt).toBe(NOW)
    expect(Math.floor(Date.now() / 1000)).toBeGreaterThan(NOW)
  })

  it('is one value for all of one call’s records', async () => {
    fake.seeds.push(seed(OTHER_POST, 'post'))
    fake.versions.push(attestation(OTHER_VERSION, OTHER_POST))

    const found = await getSeeds([POST, OTHER_POST], plain)
    expect([...found.values()].map((r) => r.readAt)).toEqual([NOW, NOW])

    at(NOW)
    const listed = await queryBySchema('post', plain)
    expect(listed.items.map((r) => r.readAt)).toEqual([NOW, NOW])
  })

  it('is set by queryBySchemaForMonth, assembleSeeds, getSeedAttestations and a changelog read', async () => {
    expect((await queryBySchemaForMonth('post', 2026, 12, plain))[0]!.readAt).toBe(NOW)

    at(NOW)
    expect((await assembleSeeds('post', [fake.seeds[0]!], plain))[0]!.readAt).toBe(NOW)

    at(NOW)
    expect((await getSeedAttestations([POST])).get(POST)!.record.readAt).toBe(NOW)

    at(NOW)
    expect((await getSeed(POST, { ...plain, include: 'changelog' }))!.readAt).toBe(NOW)

    at(NOW)
    expect((await getSeed(POST, { ...plain, include: 'data+changelog' }))!.readAt).toBe(NOW)
  })

  it('is asOf for a read pinned to a past time, and the read time for a later asOf', async () => {
    expect((await getSeed(POST, { ...plain, asOf: 500 }))!.readAt).toBe(500)
    at(NOW)
    expect((await getSeed(POST, { ...plain, asOf: NOW + 3600 }))!.readAt).toBe(NOW)
    at(NOW)
    expect((await getSeedAttestations([POST], { asOf: 500 })).get(POST)!.record.readAt).toBe(500)
  })

  it('is the read time for a versionUid pin alone', async () => {
    expect((await getSeed(POST, { ...plain, versionUid: VERSION }))!.readAt).toBe(NOW)
  })

  it('follows each seed’s own pin in getSeeds', async () => {
    fake.seeds.push(seed(OTHER_POST, 'post'))
    fake.versions.push(attestation(OTHER_VERSION, OTHER_POST))
    const found = await getSeeds([POST, OTHER_POST], { ...plain, pins: new Map([[POST, { asOf: 500 }]]) })
    expect(found.get(POST)!.readAt).toBe(500)
    expect(found.get(OTHER_POST)!.readAt).toBe(NOW)
  })

  it('is on the record, not on its expanded related seed', async () => {
    const record = (await getSeed(POST, plain))!
    expect(record.readAt).toBe(NOW)
    expect(record.data.author).toMatchObject({ seedUid: AUTHOR, name: 'Ada' })
    expect(record.data.author).not.toHaveProperty('readAt')
  })

  it('is set on a changelog-only read, and is asOf when that is earlier', async () => {
    const changelogOnly = { ...plain, include: 'changelog' as const }
    const record = (await getSeed(POST, changelogOnly))!
    expect(record.data).toEqual({})
    expect(record.readAt).toBe(NOW)

    at(NOW)
    const pinned = (await getSeed(POST, { ...changelogOnly, asOf: 500 }))!
    expect(pinned.data).toEqual({})
    expect(pinned.readAt).toBe(500)

    at(NOW)
    expect((await getSeed(POST, { ...changelogOnly, asOf: NOW + 3600 }))!.readAt).toBe(NOW)
  })
})

describe('readAt and the local source', () => {
  beforeEach(() => registerLocalQuerySource(localSource()))

  it.each(['local', 'auto'] as const)('is absent from a record the database answered (%s)', async (source) => {
    const record = (await getSeed(POST, { ...plain, source }))!
    expect(record).not.toHaveProperty('readAt')
    const listed = await queryBySchema('post', { ...plain, source })
    expect(listed.items[0]).not.toHaveProperty('readAt')
    expect((await getSeedAttestations([POST], { source })).get(POST)!.record).not.toHaveProperty('readAt')
    expect((await getSeed(POST, { ...plain, source, asOf: 500 }))).not.toHaveProperty('readAt')
  })

  it('is absent from a changelog-only record the database answered', async () => {
    const record = (await getSeed(POST, { ...plain, source: 'local', include: 'changelog' }))!
    expect(record.data).toEqual({})
    expect(record).not.toHaveProperty('readAt')
  })

  it('is set when queryBySchema with auto falls back to EAS', async () => {
    registerLocalQuerySource({ ...localSource(), listSeedsBySchemaName: async () => [] })
    const listed = await queryBySchema('post', { ...plain, source: 'auto' })
    expect(listed.items.map((r) => r.readAt)).toEqual([NOW])
  })

  it('is set on the seeds auto reads remotely', async () => {
    fake.seeds.push(seed(OTHER_POST, 'post'))
    fake.versions.push(attestation(OTHER_VERSION, OTHER_POST))
    registerLocalQuerySource({
      ...localSource(),
      getSeedsByUids: async (ids) => fake.seeds.filter((s) => s.id === POST && ids.includes(s.id)),
    })
    const found = await getSeeds([POST, OTHER_POST], { ...plain, source: 'auto' })
    expect(found.get(POST)).not.toHaveProperty('readAt')
    expect(found.get(OTHER_POST)!.readAt).toBe(NOW)
  })
})

describe('readAt and the query cache', () => {
  let cacheDir: string

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), 'query-read-at-'))
    process.env.CACHE_ENABLED = 'true'
    process.env.CACHE_DIR = cacheDir
    // The disk layer the Node entry registers.
    configurePersistentCacheFactory((config) => new FileCache(config))
    resetQueryCacheManager()
  })

  afterEach(() => {
    configurePersistentCacheFactory(() => null)
    rmSync(cacheDir, { recursive: true, force: true })
  })

  const options = { hydrateStorage: false }
  /** The indexer reports a change to the post; its attestations read the same. */
  const reportChange = () => {
    fake.changes = [{ id: uid('51'), refUID: VERSION, timeCreated: NOW + 30, revocationTime: 0 }]
  }

  it('keeps the first read’s value on a cache hit, in memory and on disk', async () => {
    expect((await getSeed(POST, options))!.readAt).toBe(NOW)
    at(NOW + 60)
    expect((await getSeed(POST, options))!.readAt).toBe(NOW)

    at(NOW)
    await queryBySchema('post', options)
    at(NOW + 60)
    const first = await queryBySchema('post', options)
    const second = await queryBySchema('post', options)
    expect(first.items[0]!.readAt).toBe(NOW)
    expect(second.items[0]).toBe(first.items[0])

    // A new manager on the same folder has only what was written to disk.
    resetQueryCacheManager()
    expect((await getSeed(POST, options))!.readAt).toBe(NOW)
    expect((await queryBySchema('post', options)).items[0]!.readAt).toBe(NOW)
  })

  it('takes a new value on a refetch, which leaves the collection and item ETags as they were', async () => {
    const itemEtag = async () =>
      (await getQueryCacheManager().getItem(POST, buildAssembleOptionsKey(options)))!.etag

    const first = await queryBySchema('post', options)
    const firstItemEtag = await itemEtag()

    at(NOW + 60)
    reportChange()
    const second = await queryBySchema('post', options)

    expect(first.items[0]!.readAt).toBe(NOW)
    expect(second.items[0]!.readAt).toBe(NOW + 60)
    expect(second.etag).toBe(first.etag)
    expect(await itemEtag()).toBe(firstItemEtag)
  })
})
