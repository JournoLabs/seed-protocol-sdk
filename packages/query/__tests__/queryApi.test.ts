import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const mockGetSeedsBySchemaName = vi.fn()
const mockGetItemVersionsFromEas = vi.fn()
const mockGetItemPropertiesFromEas = vi.fn()
const mockRequest = vi.fn()
const mockGetAttestationChangesSince = vi.fn()

vi.mock('@seedprotocol/eas', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@seedprotocol/eas')>()
  return {
    ...actual,
    getSeedsBySchemaName: (...args: unknown[]) => mockGetSeedsBySchemaName(...args),
    getItemVersionsFromEas: (...args: unknown[]) => mockGetItemVersionsFromEas(...args),
    getItemPropertiesFromEas: (...args: unknown[]) => mockGetItemPropertiesFromEas(...args),
    // Seeds by uid answer from the same mocked request as before (fixtures carry their schema names).
    getAttestationChangesSince: (...args: unknown[]) => mockGetAttestationChangesSince(...args),
    getSeedsByUidsFromEas: async (...args: unknown[]) =>
      ((await mockRequest(...args)) as { itemSeeds?: unknown[] } | undefined)?.itemSeeds ?? [],
    EasClient: {
      getEasClient: () => ({ request: mockRequest }),
    },
    setSchemaUidForSchemaDefinition: vi.fn(),
  }
})

vi.mock('../src/bootstrap.js', () => ({
  initializeQueryPlatform: vi.fn().mockResolvedValue(undefined),
}))

import { queryBySchema, getSeed } from '../src/api'
import { assembleSeeds } from '../src/assembleSeeds'
import {
  getQueryCacheManager,
  resetQueryCacheManager,
  buildAssembleOptionsKey,
} from '../src/cache/index'
import type { AttestationLike } from '../src/types'
import { BaseArweaveClient, resetGatewayCircuitBreakerForTests } from '@seedprotocol/arweave'
import { resetArweaveBodyCache } from '../src/hydrateArweaveRichText'

function propDecoded(name: string, value: string, type = 'string') {
  return JSON.stringify([{ value: { name, value, type } }])
}

function mockAssembledPost(
  seedUid: string,
  versionUid: string,
  title: string,
  timeCreated: number,
) {
  mockGetSeedsBySchemaName.mockResolvedValue([
    {
      id: seedUid,
      decodedDataJson: '',
      refUID: '0x0',
      schemaId: '0xschema',
      timeCreated,
      attester: '0xattester',
      schema: { schemaNames: [{ name: 'post' }] },
    } satisfies AttestationLike,
  ])
  mockGetItemVersionsFromEas.mockResolvedValue([
    {
      id: versionUid,
      decodedDataJson: '',
      refUID: seedUid,
      schemaId: '0xversion',
      timeCreated: timeCreated + 10,
    },
  ])
  mockGetItemPropertiesFromEas.mockResolvedValue([
    {
      id: '0xprop1',
      decodedDataJson: propDecoded('title', title),
      refUID: versionUid,
      schemaId: '0xtitleSchema',
      timeCreated: timeCreated + 20,
    },
  ])
}

describe('queryBySchema / getSeed / assembleSeeds', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRequest.mockResolvedValue({ itemSeeds: [] })
    mockGetAttestationChangesSince.mockResolvedValue([])
    resetQueryCacheManager()
    process.env.CACHE_ENABLED = 'false'
  })

  afterEach(() => {
    resetQueryCacheManager()
    delete process.env.CACHE_ENABLED
    delete process.env.CACHE_DIR
    delete process.env.CACHE_TTL
  })

  it('queryBySchema returns SeedRecord envelope with data.title', async () => {
    const seedUid = '0xseed1'
    const versionUid = '0xver1'
    mockAssembledPost(seedUid, versionUid, 'Hello Post', 100)

    const result = await queryBySchema('post', {
      limit: 10,
      skip: 0,
      relations: 'expand',
      hydrateStorage: false,
      cache: false,
    })

    expect(result.limit).toBe(10)
    expect(result.skip).toBe(0)
    expect(result.items).toHaveLength(1)
    expect(result.listed).toBe(1)
    const record = result.items[0]!
    expect(record.seedUid).toBe(seedUid)
    expect(record.schemaName).toBe('post')
    expect(record.versionUid).toBe(versionUid)
    expect(record.data.title).toBe('Hello Post')
    expect(record.data.seedUid).toBe(seedUid)
  })

  it('getSeed returns null when attestation missing', async () => {
    mockRequest.mockResolvedValue({ itemSeeds: [] })
    const result = await getSeed('0xmissing', {
      hydrateStorage: false,
      cache: false,
    })
    expect(result).toBeNull()
  })

  it('assembleSeeds picks latest property attestation on the latest version', async () => {
    const seedUid = '0xseed2'
    const versionUid = '0xver2'
    const seeds: AttestationLike[] = [
      {
        id: seedUid,
        decodedDataJson: '',
        refUID: '0x0',
        schemaId: '0xschema',
        timeCreated: 1,
        schema: { schemaNames: [{ name: 'post' }] },
      },
    ]
    mockGetItemVersionsFromEas.mockResolvedValue([
      {
        id: versionUid,
        decodedDataJson: '',
        refUID: seedUid,
        schemaId: '0xversion',
        timeCreated: 50,
      },
    ])
    mockGetItemPropertiesFromEas.mockResolvedValue([
      {
        id: '0xold',
        decodedDataJson: propDecoded('title', 'Old'),
        refUID: versionUid,
        schemaId: '0xtitleSchema',
        timeCreated: 10,
      },
      {
        id: '0xnew',
        decodedDataJson: propDecoded('title', 'New'),
        refUID: versionUid,
        schemaId: '0xtitleSchema',
        timeCreated: 99,
      },
    ])

    const records = await assembleSeeds('post', seeds, {
      relations: 'expand',
      hydrateStorage: false,
    })
    expect(records[0]!.data.title).toBe('New')
  })

  it('getSeed with data+changelog returns version diffs', async () => {
    const seedUid = '0xseedCl'
    const v1 = '0xv1'
    const v2 = '0xv2'
    mockRequest.mockResolvedValue({
      itemSeeds: [
        {
          id: seedUid,
          decodedDataJson: '',
          refUID: '0x0',
          schemaId: '0xschema',
          timeCreated: 100,
          attester: '0xattester',
          schema: { schemaNames: [{ name: 'post' }] },
        },
      ],
    })
    mockGetItemVersionsFromEas.mockResolvedValue([
      {
        id: v1,
        decodedDataJson: '',
        refUID: seedUid,
        schemaId: '0xversion',
        timeCreated: 110,
      },
      {
        id: v2,
        decodedDataJson: '',
        refUID: seedUid,
        schemaId: '0xversion',
        timeCreated: 210,
      },
    ])
    mockGetItemPropertiesFromEas.mockImplementation(
      async ({ versionUids }: { versionUids: string[] }) => {
        const props: AttestationLike[] = []
        if (versionUids.includes(v1)) {
          props.push({
            id: '0xp1',
            decodedDataJson: propDecoded('title', 'First'),
            refUID: v1,
            schemaId: '0xtitleSchema',
            timeCreated: 120,
          })
        }
        if (versionUids.includes(v2)) {
          props.push({
            id: '0xp2',
            decodedDataJson: propDecoded('title', 'Second'),
            refUID: v2,
            schemaId: '0xtitleSchema',
            timeCreated: 220,
          })
        }
        return props
      },
    )

    const result = await getSeed(seedUid, {
      include: 'data+changelog',
      relations: 'expand',
      hydrateStorage: false,
      cache: false,
    })

    expect(result?.data.title).toBe('Second')
    expect(result?.changelog).toHaveLength(2)
    expect(result?.changelog?.[0]).toMatchObject({
      type: 'version',
      versionUid: v1,
      before: {},
      after: { title: 'First' },
    })
    expect(result?.changelog?.[1]).toMatchObject({
      type: 'version',
      versionUid: v2,
      before: { title: 'First' },
      after: { title: 'Second' },
      changedKeys: ['title'],
    })
  })

  it('getSeed include changelog sets empty data', async () => {
    const seedUid = '0xseedClOnly'
    const v1 = '0xv1only'
    mockRequest.mockResolvedValue({
      itemSeeds: [
        {
          id: seedUid,
          decodedDataJson: '',
          refUID: '0x0',
          schemaId: '0xschema',
          timeCreated: 50,
          schema: { schemaNames: [{ name: 'post' }] },
        },
      ],
    })
    mockGetItemVersionsFromEas.mockResolvedValue([
      {
        id: v1,
        decodedDataJson: '',
        refUID: seedUid,
        schemaId: '0xversion',
        timeCreated: 60,
      },
    ])
    mockGetItemPropertiesFromEas.mockResolvedValue([
      {
        id: '0xp',
        decodedDataJson: propDecoded('title', 'Only'),
        refUID: v1,
        schemaId: '0xtitleSchema',
        timeCreated: 70,
      },
    ])

    const result = await getSeed(seedUid, {
      include: 'changelog',
      cache: false,
    })
    expect(result?.data).toEqual({})
    expect(result?.versionUid).toBe(v1)
    expect(result?.changelog).toHaveLength(1)
  })
})

describe('queryBySchema / getSeed caching', () => {
  let cacheDir: string

  beforeEach(() => {
    vi.clearAllMocks()
    mockRequest.mockResolvedValue({ itemSeeds: [] })
    mockGetAttestationChangesSince.mockResolvedValue([])
    cacheDir = mkdtempSync(join(tmpdir(), 'query-api-cache-'))
    resetQueryCacheManager()
    process.env.CACHE_ENABLED = 'true'
    process.env.CACHE_DIR = cacheDir
    process.env.CACHE_TTL = '3600'
  })

  afterEach(() => {
    resetQueryCacheManager()
    delete process.env.CACHE_ENABLED
    delete process.env.CACHE_DIR
    delete process.env.CACHE_TTL
    rmSync(cacheDir, { recursive: true, force: true })
  })

  const uncachedOpts = { limit: 10, skip: 0, relations: 'expand' as const, hydrateStorage: false }
  const optionsKey = buildAssembleOptionsKey(uncachedOpts)

  it('caches collection on skip=0 and returns etag', async () => {
    mockAssembledPost('0xseed1', '0xver1', 'Cached', 100)
    const first = await queryBySchema('post', uncachedOpts)
    expect(first.etag).toMatch(/^"[a-f0-9]{16}"$/)
    expect(mockGetSeedsBySchemaName).toHaveBeenCalledTimes(1)
    expect(mockGetItemPropertiesFromEas).toHaveBeenCalledTimes(1)

    const second = await queryBySchema('post', uncachedOpts)
    expect(second.items[0]!.data.title).toBe('Cached')
    expect(second.etag).toBe(first.etag)
    // The seed list is fetched every time; unchanged seeds are not assembled again.
    expect(mockGetSeedsBySchemaName).toHaveBeenCalledTimes(2)
    expect(mockGetAttestationChangesSince).toHaveBeenCalledTimes(1)
    // The listed seed's own revocation shows in the list, so its uid isn't in `ids`.
    expect(mockGetAttestationChangesSince.mock.calls[0]![0]).toMatchObject({
      refUIDs: expect.arrayContaining(['0xseed1', '0xver1']),
      ids: [],
    })
    expect(mockGetItemPropertiesFromEas).toHaveBeenCalledTimes(1)
  })

  it('reads a listed body again from the collection cache when no gateway had it', async () => {
    BaseArweaveClient.setHost('arweave.net')
    resetArweaveBodyCache()
    resetGatewayCircuitBreakerForTests()
    const bodyUrl = `https://arweave.net/raw/${'t'.repeat(43)}`
    mockAssembledPost('0xseed1', '0xver1', 'Listed', 100)
    mockGetItemPropertiesFromEas.mockResolvedValue([
      {
        id: '0xprop1',
        decodedDataJson: propDecoded('html', bodyUrl),
        refUID: '0xver1',
        schemaId: '0xhtmlSchema',
        timeCreated: 120,
      },
    ])
    let gatewaysHaveIt = false
    const fetchMock = vi.fn(async () =>
      gatewaysHaveIt
        ? {
            ok: true,
            status: 200,
            headers: { get: () => 'text/html; charset=utf-8' },
            arrayBuffer: async () => new TextEncoder().encode('<p>body</p>').buffer,
          }
        : { ok: false, status: 404, headers: { get: () => '' } },
    )
    vi.stubGlobal('fetch', fetchMock)
    try {
      const opts = { limit: 10 }
      const unread = await queryBySchema('post', opts)
      expect(unread.items[0]!.data.html).toBe(bodyUrl)
      expect(unread.items[0]!.unreadStorage).toEqual(['html'])

      gatewaysHaveIt = true
      const read = await queryBySchema('post', opts)
      expect(mockGetItemPropertiesFromEas).toHaveBeenCalledTimes(1)
      expect(read.items[0]!.data.html).toBe('<p>body</p>')
      expect(read.items[0]!.unreadStorage).toBeUndefined()
      expect(read.etag).not.toBe(unread.etag)

      fetchMock.mockClear()
      const again = await queryBySchema('post', opts)
      expect(again.items[0]!.data.html).toBe('<p>body</p>')
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a warm read sends the change check alongside the seed list', async () => {
    mockAssembledPost('0xseed1', '0xver1', 'Cached', 100)
    await queryBySchema('post', uncachedOpts)

    let releaseList!: () => void
    const listed = mockGetSeedsBySchemaName.mock.results[0]!.value as Promise<unknown>
    mockGetSeedsBySchemaName.mockImplementationOnce(
      () => new Promise((resolve) => (releaseList = () => resolve(listed))),
    )
    const read = queryBySchema('post', uncachedOpts)
    await vi.waitFor(() => expect(mockGetAttestationChangesSince).toHaveBeenCalledTimes(1))
    releaseList()
    expect((await read).items[0]!.data.title).toBe('Cached')
  })

  it('a revoked related seed still marks the listed seed changed', async () => {
    const seed = { decodedDataJson: '', refUID: '0x0', schemaId: '0xschema', attester: '0xattester' }
    mockGetSeedsBySchemaName.mockResolvedValue([
      { ...seed, id: '0xseed1', timeCreated: 100, schema: { schemaNames: [{ name: 'post' }] } },
    ])
    mockRequest.mockResolvedValue({
      itemSeeds: [
        { ...seed, id: '0xauthor1', timeCreated: 50, schema: { schemaNames: [{ name: 'identity' }] } },
      ],
    })
    const versions = [
      { id: '0xver1', decodedDataJson: '', refUID: '0xseed1', schemaId: '0xversion', timeCreated: 110 },
      { id: '0xaver1', decodedDataJson: '', refUID: '0xauthor1', schemaId: '0xversion', timeCreated: 60 },
    ]
    mockGetItemVersionsFromEas.mockImplementation(async ({ seedUids }: { seedUids: string[] }) =>
      versions.filter((v) => seedUids.includes(v.refUID)),
    )
    const properties = [
      {
        id: '0xprop1',
        decodedDataJson: propDecoded('author_id', '0xauthor1', 'bytes32'),
        refUID: '0xver1',
        schemaId: '0xauthorSchema',
        timeCreated: 120,
      },
      {
        id: '0xprop2',
        decodedDataJson: propDecoded('display_name', 'Ada'),
        refUID: '0xaver1',
        schemaId: '0xnameSchema',
        timeCreated: 70,
      },
    ]
    mockGetItemPropertiesFromEas.mockImplementation(
      async ({ versionUids }: { versionUids: string[] }) =>
        properties.filter((p) => versionUids.includes(p.refUID)),
    )
    await queryBySchema('post', uncachedOpts)
    expect(mockGetItemPropertiesFromEas).toHaveBeenCalledTimes(2)

    mockRequest.mockResolvedValue({ itemSeeds: [] })
    mockGetAttestationChangesSince.mockResolvedValue([
      { id: '0xauthor1', refUID: '0x0', timeCreated: 50, revocationTime: 9_999_999_999 },
    ])
    await queryBySchema('post', uncachedOpts)
    expect(mockGetAttestationChangesSince.mock.calls[0]![0].ids).toEqual(['0xauthor1'])
    // Assembled again; the revoked author no longer comes back, so it adds no properties request.
    expect(mockGetItemVersionsFromEas).toHaveBeenCalledWith(
      expect.objectContaining({ seedUids: ['0xseed1'] }),
    )
    expect(mockGetItemPropertiesFromEas).toHaveBeenCalledTimes(3)
    mockGetItemVersionsFromEas.mockReset()
    mockGetItemPropertiesFromEas.mockReset()
  })

  it('checks cached seeds that are no longer listed, and ignores their changes', async () => {
    mockAssembledPost('0xseed1', '0xver1', 'One', 100)
    await queryBySchema('post', uncachedOpts)

    mockAssembledPost('0xseed2', '0xver2', 'Two', 200)
    mockGetAttestationChangesSince.mockResolvedValue([
      { id: '0xprop9', refUID: '0xver1', timeCreated: 9_999_999_999, revocationTime: 0 },
    ])
    const second = await queryBySchema('post', uncachedOpts)
    expect(mockGetAttestationChangesSince.mock.calls[0]![0].refUIDs).toEqual(
      expect.arrayContaining(['0xseed1', '0xver1']),
    )
    expect(second.items.map((r) => r.seedUid)).toEqual(['0xseed2'])
    expect(mockGetItemVersionsFromEas).toHaveBeenLastCalledWith(
      expect.objectContaining({ seedUids: ['0xseed2'] }),
    )
  })

  it('a patch edit on the same version reaches the cached collection and item', async () => {
    mockAssembledPost('0xseed1', '0xver1', 'Before', 100)
    const first = await queryBySchema('post', uncachedOpts)

    // New property attestation on the existing version (default 'patch' publish).
    mockAssembledPost('0xseed1', '0xver1', 'After', 100)
    mockGetAttestationChangesSince.mockResolvedValue([
      { id: '0xprop2', refUID: '0xver1', timeCreated: 9_999_999_999, revocationTime: 0 },
    ])
    const second = await queryBySchema('post', uncachedOpts)
    expect(second.items[0]!.data.title).toBe('After')
    expect(second.etag).not.toBe(first.etag)
    expect(
      (await getQueryCacheManager().getItem('0xseed1', optionsKey))?.record.data.title,
    ).toBe('After')
  })

  it('assembles only seeds new to the list, and drops seeds no longer listed', async () => {
    mockAssembledPost('0xseed1', '0xver1', 'One', 100)
    await queryBySchema('post', uncachedOpts)

    mockAssembledPost('0xseed2', '0xver2', 'Two', 200)
    const second = await queryBySchema('post', uncachedOpts)
    expect(second.items.map((r) => r.seedUid)).toEqual(['0xseed2'])
    expect(mockGetItemVersionsFromEas).toHaveBeenLastCalledWith(
      expect.objectContaining({ seedUids: ['0xseed2'] }),
    )
  })

  it('a failed change check fails the read instead of serving unchecked data', async () => {
    mockAssembledPost('0xseed1', '0xver1', 'One', 100)
    await queryBySchema('post', uncachedOpts)
    expect(mockGetItemPropertiesFromEas).toHaveBeenCalledTimes(1)

    mockGetAttestationChangesSince.mockRejectedValueOnce(new Error('indexer down'))
    await expect(queryBySchema('post', uncachedOpts)).rejects.toThrow('indexer down')
  })

  it('keeps collections for different assemble options apart', async () => {
    mockAssembledPost('0xseed1', '0xver1', 'One', 100)
    await queryBySchema('post', uncachedOpts)
    await queryBySchema('post', { ...uncachedOpts, relations: 'uids' })
    expect(mockGetItemPropertiesFromEas).toHaveBeenCalledTimes(2)
    expect(
      await getQueryCacheManager().getCollection(
        'post',
        buildAssembleOptionsKey({ relations: 'uids', hydrateStorage: false }),
      ),
    ).not.toBeNull()
  })

  describe('maxAge', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-10-21T12:00:00Z'))
    })
    afterEach(() => {
      vi.useRealTimers()
      delete process.env.CACHE_MAX_AGE
    })

    it('serves a collection checked within maxAge without a request, then checks again', async () => {
      mockAssembledPost('0xseed1', '0xver1', 'One', 100)
      const opts = { ...uncachedOpts, maxAge: 60 }
      const first = await queryBySchema('post', opts)
      expect(mockGetSeedsBySchemaName).toHaveBeenCalledTimes(1)

      vi.setSystemTime(new Date('2026-10-21T12:00:59Z'))
      const second = await queryBySchema('post', opts)
      expect(second.items[0]!.data.title).toBe('One')
      expect(second.etag).toBe(first.etag)
      expect(second.listed).toBe(first.listed)
      expect(second.listed).toBe(1)
      expect(mockGetSeedsBySchemaName).toHaveBeenCalledTimes(1)
      expect(mockGetAttestationChangesSince).not.toHaveBeenCalled()

      vi.setSystemTime(new Date('2026-10-21T12:01:00Z'))
      await queryBySchema('post', opts)
      expect(mockGetSeedsBySchemaName).toHaveBeenCalledTimes(2)
      expect(mockGetAttestationChangesSince).toHaveBeenCalledTimes(1)
    })

    it('says whether more follow a page, from the page read and from a checked collection', async () => {
      mockAssembledPost('0xseed1', '0xver1', 'One', 100)
      const [seed] = (await mockGetSeedsBySchemaName('post')) as AttestationLike[]
      const older = { ...seed!, id: '0xseed0', timeCreated: 50 }
      mockGetSeedsBySchemaName.mockReset()
      mockGetSeedsBySchemaName.mockImplementation(async (_name: string, limit: number, skip: number) =>
        [seed, older].slice(skip, skip + limit),
      )

      const page = { ...uncachedOpts, limit: 1, maxAge: 60 }
      const first = await queryBySchema('post', page)
      expect(first).toMatchObject({ listed: 1, hasMore: true })
      expect(first.items.map((r) => r.seedUid)).toEqual(['0xseed1'])
      const again = await queryBySchema('post', page)
      expect(again).toMatchObject({ listed: 1, hasMore: true })
      expect(mockGetSeedsBySchemaName).toHaveBeenCalledTimes(1)

      const filtered = { ...uncachedOpts, limit: 1, attesters: ['0x' + '1'.repeat(40)] }
      expect(await queryBySchema('post', filtered)).toMatchObject({ listed: 1, hasMore: true })
      expect(await queryBySchema('post', { ...filtered, skip: 1 })).toMatchObject({ listed: 1, hasMore: false })
      expect(await queryBySchema('post', { ...uncachedOpts, limit: 2 })).toMatchObject({ listed: 2, hasMore: false })
    })

    it('checks every read by default', async () => {
      mockAssembledPost('0xseed1', '0xver1', 'One', 100)
      await queryBySchema('post', uncachedOpts)
      await queryBySchema('post', uncachedOpts)
      expect(mockGetSeedsBySchemaName).toHaveBeenCalledTimes(2)
    })

    it('takes its default from CACHE_MAX_AGE, and a per-call 0 overrides it', async () => {
      process.env.CACHE_MAX_AGE = '60'
      resetQueryCacheManager()
      mockAssembledPost('0xseed1', '0xver1', 'One', 100)
      await queryBySchema('post', uncachedOpts)
      await queryBySchema('post', uncachedOpts)
      expect(mockGetSeedsBySchemaName).toHaveBeenCalledTimes(1)
      await queryBySchema('post', { ...uncachedOpts, maxAge: 0 })
      expect(mockGetSeedsBySchemaName).toHaveBeenCalledTimes(2)
    })

    it('checks again when a read with another limit rewrote the collection', async () => {
      mockAssembledPost('0xseed1', '0xver1', 'One', 100)
      const opts = { ...uncachedOpts, maxAge: 60 }
      await queryBySchema('post', opts)
      mockAssembledPost('0xseed2', '0xver2', 'Two', 200)
      await queryBySchema('post', { ...opts, limit: 1 })
      expect(mockGetSeedsBySchemaName).toHaveBeenCalledTimes(2)

      const third = await queryBySchema('post', opts)
      expect(mockGetSeedsBySchemaName).toHaveBeenCalledTimes(3)
      expect(third.items.map((r) => r.seedUid)).toEqual(['0xseed2'])
    })

    it('forgets checks when the collection is cleared', async () => {
      mockAssembledPost('0xseed1', '0xver1', 'One', 100)
      const opts = { ...uncachedOpts, maxAge: 60 }
      await queryBySchema('post', opts)
      await getQueryCacheManager().clearCollection('post')
      await queryBySchema('post', opts)
      expect(mockGetSeedsBySchemaName).toHaveBeenCalledTimes(2)
    })
  })

  describe('schema name as given', () => {
    // The listing attaches the name it was asked for, as getSeedsBySchemaName does.
    const listAsNamed = () => {
      const listed = mockGetSeedsBySchemaName.getMockImplementation()
      mockGetSeedsBySchemaName.mockImplementation(async (name: string, ...rest: unknown[]) =>
        ((await listed!(name, ...rest)) as AttestationLike[]).map((seed) => ({
          ...seed,
          schema: { schemaNames: [{ name }] },
        })),
      )
    }

    it('lists and caches under the EAS name, so a later getSeed agrees', async () => {
      mockAssembledPost('0xseed1', '0xver1', 'Named', 100)
      listAsNamed()

      const listed = await queryBySchema('Post', uncachedOpts)
      expect(listed.items.map((r) => r.schemaName)).toEqual(['post'])
      expect(mockGetSeedsBySchemaName.mock.calls[0]![0]).toBe('post')
      const cached = await getSeed('0xseed1', { relations: 'expand', hydrateStorage: false })
      expect(cached?.schemaName).toBe('post')
    })

    it('clearCollection takes the name in any form', async () => {
      mockAssembledPost('0xseed1', '0xver1', 'Named', 100)
      await queryBySchema('Post', uncachedOpts)
      await getQueryCacheManager().clearCollection('post')
      expect(await getQueryCacheManager().getCollection('Post', optionsKey)).toBeNull()

      await queryBySchema('post', uncachedOpts)
      await getQueryCacheManager().clearCollection('Post')
      expect(await getQueryCacheManager().getCollection('post', optionsKey)).toBeNull()
    })
  })

  it('cache:false bypasses collection cache', async () => {
    mockAssembledPost('0xseed1', '0xver1', 'A', 100)
    await queryBySchema('post', { ...uncachedOpts, cache: false })
    expect(await getQueryCacheManager().getCollection('post', optionsKey)).toBeNull()
  })

  it('skip > 0 bypasses collection cache', async () => {
    mockAssembledPost('0xseed1', '0xver1', 'Page2', 100)
    const result = await queryBySchema('post', { ...uncachedOpts, skip: 10 })
    expect(result.etag).toBeUndefined()
    expect(await getQueryCacheManager().getCollection('post', optionsKey)).toBeNull()
    expect(
      (await getQueryCacheManager().getItem('0xseed1', optionsKey))?.record.data
        .title,
    ).toBe('Page2')
  })

  it('getSeed hits item cache after collection populate, after checking for changes', async () => {
    mockAssembledPost('0xseed1', '0xver1', 'FromCollection', 100)
    await queryBySchema('post', uncachedOpts)

    mockRequest.mockClear()
    const hit = await getSeed('0xseed1', {
      relations: 'expand',
      hydrateStorage: false,
    })
    expect(hit?.data.title).toBe('FromCollection')
    expect(mockRequest).not.toHaveBeenCalled()
    expect(mockGetAttestationChangesSince).toHaveBeenCalledTimes(1)
  })

  it('getSeed re-assembles a cached seed that changed', async () => {
    mockAssembledPost('0xseed1', '0xver1', 'Before', 100)
    mockRequest.mockResolvedValue({
      itemSeeds: [
        {
          id: '0xseed1',
          decodedDataJson: '',
          refUID: '0x0',
          schemaId: '0xschema',
          timeCreated: 100,
          schema: { schemaNames: [{ name: 'post' }] },
        },
      ],
    })
    const opts = { relations: 'expand' as const, hydrateStorage: false }
    expect((await getSeed('0xseed1', opts))?.data.title).toBe('Before')

    mockAssembledPost('0xseed1', '0xver2', 'New version', 100)
    mockGetAttestationChangesSince.mockResolvedValue([
      { id: '0xver2', refUID: '0xseed1', timeCreated: 9_999_999_999, revocationTime: 0 },
    ])
    const after = await getSeed('0xseed1', opts)
    expect(after?.data.title).toBe('New version')
    expect(after?.versionUid).toBe('0xver2')
  })

  it('getSeed returns null and drops the cached item when the seed was revoked', async () => {
    mockAssembledPost('0xseed1', '0xver1', 'Live', 100)
    await queryBySchema('post', uncachedOpts)

    mockGetAttestationChangesSince.mockResolvedValue([
      { id: '0xseed1', refUID: '0x0', timeCreated: 100, revocationTime: 9_999_999_999 },
    ])
    mockRequest.mockResolvedValue({ itemSeeds: [] })
    expect(await getSeed('0xseed1', { relations: 'expand', hydrateStorage: false })).toBeNull()
    expect(await getQueryCacheManager().getItem('0xseed1', optionsKey)).toBeNull()
  })

  describe('cached records are frozen', () => {
    const seedRow = {
      id: '0xseed1',
      decodedDataJson: '',
      refUID: '0x0',
      schemaId: '0xschema',
      timeCreated: 100,
      schema: { schemaNames: [{ name: 'post' }] },
    }
    const writeTitle = (record: { data: object }) => () => {
      ;(record.data as Record<string, unknown>).title = 'mutated'
    }

    it('queryBySchema results throw on mutation, fresh or cached, and the cache keeps its content', async () => {
      mockAssembledPost('0xseed1', '0xver1', 'Original', 100)
      const first = await queryBySchema('post', uncachedOpts)
      expect(writeTitle(first.items[0]!)).toThrow(TypeError)

      const second = await queryBySchema('post', uncachedOpts)
      expect(writeTitle(second.items[0]!)).toThrow(TypeError)
      expect(second.items[0]!.data.title).toBe('Original')
      expect(second.etag).toBe(first.etag)
      // The items array is the caller's own.
      second.items.pop()
      expect((await queryBySchema('post', uncachedOpts)).items).toHaveLength(1)
    })

    it('getSeed results throw on mutation, fresh or cached', async () => {
      mockAssembledPost('0xseed1', '0xver1', 'Original', 100)
      mockRequest.mockResolvedValue({ itemSeeds: [seedRow] })
      const opts = { relations: 'expand' as const, hydrateStorage: false }

      const fresh = await getSeed('0xseed1', opts)
      expect(writeTitle(fresh!)).toThrow(TypeError)

      mockRequest.mockClear()
      const hit = await getSeed('0xseed1', opts)
      expect(mockRequest).not.toHaveBeenCalled()
      expect(writeTitle(hit!)).toThrow(TypeError)
      expect(hit!.data.title).toBe('Original')
    })

    it('a cached changelog is frozen too', async () => {
      mockAssembledPost('0xseed1', '0xver1', 'Original', 100)
      mockRequest.mockResolvedValue({ itemSeeds: [seedRow] })
      const result = await getSeed('0xseed1', {
        include: 'data+changelog',
        relations: 'expand',
        hydrateStorage: false,
      })
      expect(() => (result!.changelog as unknown[]).push({})).toThrow(TypeError)
    })
  })

  describe('uidPrefix', () => {
    const SEED = '0xfd8c50ca' + '0'.repeat(56)

    it('lists by normalized prefix, skips the collection cache, writes items through', async () => {
      mockAssembledPost(SEED, '0xver1', 'Found', 100)
      const result = await queryBySchema('post', { ...uncachedOpts, uidPrefix: 'FD8C50CA', limit: 16 })

      expect(result.items.map((r) => r.data.title)).toEqual(['Found'])
      expect(result.etag).toBeUndefined()
      expect(mockGetSeedsBySchemaName).toHaveBeenCalledWith('post', 17, 0, { uidPrefix: '0xfd8c50ca' })
      expect(await getQueryCacheManager().getCollection('post', optionsKey)).toBeNull()
      expect((await getQueryCacheManager().getItem(SEED, optionsKey))?.record.data.title).toBe('Found')
    })

    it('does not touch an existing collection', async () => {
      mockAssembledPost(SEED, '0xver1', 'Listed', 100)
      const listed = await queryBySchema('post', uncachedOpts)
      await queryBySchema('post', { ...uncachedOpts, uidPrefix: '0xfd8c' })
      expect((await getQueryCacheManager().getCollection('post', optionsKey))?.etag).toBe(listed.etag)
    })

    it('returns no items, without a request, for an invalid prefix', async () => {
      for (const uidPrefix of ['', '0x', 'fd8', 'xyz12345', '0x' + 'a'.repeat(65)]) {
        expect((await queryBySchema('post', { ...uncachedOpts, uidPrefix })).items).toEqual([])
      }
      expect(mockGetSeedsBySchemaName).not.toHaveBeenCalled()
    })

    it('drops a matching seed whose versions were all revoked', async () => {
      mockAssembledPost(SEED, '0xver1', 'Gone', 100)
      mockGetItemVersionsFromEas.mockResolvedValue([
        { id: '0xver1', decodedDataJson: '', refUID: SEED, schemaId: '0xversion', timeCreated: 110, revoked: true },
      ])
      expect((await queryBySchema('post', { ...uncachedOpts, uidPrefix: '0xfd8c50ca' })).items).toEqual([])
    })
  })

  describe('attesters', () => {
    const SEED = '0x' + 'ab'.repeat(32)
    const OWNER = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'

    it('lists by normalized attesters, skips the collection cache, writes items through', async () => {
      mockAssembledPost(SEED, '0xver1', 'Owned', 100)
      const result = await queryBySchema('post', {
        ...uncachedOpts,
        attesters: [OWNER, OWNER.toUpperCase().replace('0X', '0x'), 'nope'],
        limit: 16,
        skip: 32,
      })

      expect(result.items.map((r) => r.data.title)).toEqual(['Owned'])
      expect(result.etag).toBeUndefined()
      expect(mockGetSeedsBySchemaName).toHaveBeenCalledWith('post', 17, 32, {
        attesters: [OWNER.toLowerCase()],
      })
      expect(await getQueryCacheManager().getCollection('post', optionsKey)).toBeNull()
      expect((await getQueryCacheManager().getItem(SEED, optionsKey))?.record.data.title).toBe('Owned')
    })

    it('does not touch an existing collection', async () => {
      mockAssembledPost(SEED, '0xver1', 'Listed', 100)
      const listed = await queryBySchema('post', uncachedOpts)
      await queryBySchema('post', { ...uncachedOpts, attesters: [OWNER] })
      expect((await getQueryCacheManager().getCollection('post', optionsKey))?.etag).toBe(listed.etag)
    })

    it('returns no items, without a request, when no attester is an address', async () => {
      for (const attesters of [[], [''], ['0x1234', 'not-an-address']]) {
        expect((await queryBySchema('post', { ...uncachedOpts, attesters })).items).toEqual([])
      }
      expect(mockGetSeedsBySchemaName).not.toHaveBeenCalled()
    })

    it('combines with uidPrefix', async () => {
      mockAssembledPost(SEED, '0xver1', 'Both', 100)
      await queryBySchema('post', { ...uncachedOpts, attesters: [OWNER], uidPrefix: 'ABAB' })
      expect(mockGetSeedsBySchemaName).toHaveBeenCalledWith('post', 11, 0, {
        uidPrefix: '0xabab',
        attesters: [OWNER.toLowerCase()],
      })
    })
  })

  it('data+changelog does not share cache with data-only', async () => {
    const seedUid = '0xseedSep'
    const v1 = '0xvsep1'
    const v2 = '0xvsep2'
    mockRequest.mockResolvedValue({
      itemSeeds: [
        {
          id: seedUid,
          decodedDataJson: '',
          refUID: '0x0',
          schemaId: '0xschema',
          timeCreated: 100,
          schema: { schemaNames: [{ name: 'post' }] },
        },
      ],
    })
    mockGetItemVersionsFromEas.mockResolvedValue([
      {
        id: v1,
        decodedDataJson: '',
        refUID: seedUid,
        schemaId: '0xversion',
        timeCreated: 110,
      },
      {
        id: v2,
        decodedDataJson: '',
        refUID: seedUid,
        schemaId: '0xversion',
        timeCreated: 210,
      },
    ])
    mockGetItemPropertiesFromEas.mockResolvedValue([
      {
        id: '0xp1',
        decodedDataJson: propDecoded('title', 'First'),
        refUID: v1,
        schemaId: '0xtitleSchema',
        timeCreated: 120,
      },
      {
        id: '0xp2',
        decodedDataJson: propDecoded('title', 'Second'),
        refUID: v2,
        schemaId: '0xtitleSchema',
        timeCreated: 220,
      },
    ])

    const withCl = await getSeed(seedUid, {
      include: 'data+changelog',
      relations: 'expand',
      hydrateStorage: false,
    })
    expect(withCl?.changelog?.length).toBeGreaterThan(0)

    const dataKey = buildAssembleOptionsKey({
      relations: 'expand',
      hydrateStorage: false,
    })
    const clKey = buildAssembleOptionsKey({
      include: 'data+changelog',
      relations: 'expand',
      hydrateStorage: false,
    })
    expect(dataKey).not.toBe(clKey)
    expect(await getQueryCacheManager().getItem(seedUid, dataKey)).toBeNull()
    expect(
      (await getQueryCacheManager().getItem(seedUid, clKey))?.record.changelog,
    ).toHaveLength(2)
  })
})
