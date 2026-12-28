/** Listings of a renamed model read the Seeds under all its names, in one order (ADR 0043). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BaseEasClient, BaseQueryClient, seedSchemaUid } from '@seedprotocol/eas'

vi.mock('../src/bootstrap.js', () => ({
  initializeQueryPlatform: vi.fn().mockResolvedValue(undefined),
}))

import { getSeed, queryBySchema, queryBySchemaForMonth } from '../src/api'
import { resetQueryCacheManager } from '../src/cache/index'
import { setQueryModels } from '../src/queryModels'

const ATTESTER = '0x1234567890123456789012345678901234567890'
const uid = (n: number) => '0x' + n.toString(16).padStart(64, 'a')
const AUTHOR = seedSchemaUid('bytes32 author')
const WRITER = seedSchemaUid('bytes32 writer')
const MARCH = Date.UTC(2026, 2, 10) / 1000

type Row = { id: string; schemaId: string; refUID: string; timeCreated: number; attester: string; revoked: boolean; decodedDataJson: string }
const row = (n: number, schemaId: string, timeCreated: number, refUID = '0x' + '0'.repeat(64)): Row => ({
  id: uid(n), schemaId, refUID, timeCreated, attester: ATTESTER, revoked: false, decodedDataJson: '[]',
})
// Interleaved in time: a merge of two listings would order or page them differently.
const seeds = [row(6, AUTHOR, MARCH + 6), row(5, WRITER, MARCH + 5), row(4, AUTHOR, MARCH + 4), row(3, WRITER, MARCH + 3)]
const versions = seeds.map((seed, i) => row(0x20 + i, uid(0xff), seed.timeCreated, seed.id))

let listings: any[]

beforeEach(() => {
  listings = []
  resetQueryCacheManager()
  BaseQueryClient.configure({
    getQueryClient: () => ({ fetchQuery: ({ queryFn }: any) => queryFn(), getQueryData: () => undefined, removeQueries: async () => {} }),
  } as never)
  const request = async (document: any, variables: any) => {
    const operation = document.definitions[0].name.value as string
    const where = variables?.where ?? {}
    if (operation === 'GetSeedsLean') {
      const listing = !where.id
      if (listing) listings.push(variables)
      const schemaIds: string[] | undefined = where.schemaId && (where.schemaId.in ?? [where.schemaId.equals])
      const itemSeeds = seeds.filter(
        (seed) => (!schemaIds || schemaIds.includes(seed.schemaId)) && (!where.id?.in || where.id.in.includes(seed.id)),
      )
      return { itemSeeds: itemSeeds.slice(variables.skip ?? 0, (variables.skip ?? 0) + (variables.take ?? 100)) }
    }
    if (operation === 'GetSchemas') {
      return { schemas: [{ id: AUTHOR, schema: 'bytes32 author' }, { id: WRITER, schema: 'bytes32 writer' }].map((s) => ({ ...s, resolver: '0x' + '0'.repeat(40), revocable: true })) }
    }
    if (operation === 'GetVersions') return { itemVersions: versions.filter((v) => where.refUID.in.includes(v.refUID)) }
    return { itemProperties: [], changes: [] }
  }
  BaseEasClient.configure({ getEasClient: () => ({ request }) } as never)
})
afterEach(() => setQueryModels(null))

const models = { Writer: { previousNames: ['Author'], properties: {} } }
const options = { source: 'remote', hydrateStorage: false } as const
const shown = (items: readonly { seedUid: string; schemaName: string }[]) => items.map((r) => [r.seedUid, r.schemaName])
const all = [[uid(6), 'author'], [uid(5), 'writer'], [uid(4), 'author'], [uid(3), 'writer']]

describe('listing a renamed model', () => {
  it.each(['Writer', 'Author'])('queryBySchema(%s) lists both names in one order, a page at a time', async (name) => {
    setQueryModels(models)
    const first = await queryBySchema(name, { ...options, limit: 3 })
    const second = await queryBySchema(name, { ...options, limit: 3, skip: first.listed })
    expect(shown(first.items)).toEqual(all.slice(0, 3))
    expect(first.hasMore).toBe(true)
    expect(shown(second.items)).toEqual(all.slice(3))
    expect(second.hasMore).toBe(false)
    expect(listings).toHaveLength(2)
  })

  it('getSeed names a record as the listing does', async () => {
    setQueryModels(models)
    const listed = await queryBySchema('Writer', { ...options, cache: false })
    const read = await getSeed(uid(6), { ...options, cache: false })
    expect(read?.schemaName).toBe(listed.items[0]!.schemaName)
  })

  it('queryBySchemaForMonth lists both names', async () => {
    setQueryModels(models)
    expect(shown(await queryBySchemaForMonth('Writer', 2026, 3, options))).toEqual(all)
  })

  it('without models, a name reads one EAS schema', async () => {
    expect(shown((await queryBySchema('Writer', options)).items)).toEqual([all[1], all[3]])
    expect(shown((await queryBySchema('Author', options)).items)).toEqual([all[0], all[2]])
    expect(shown(await queryBySchemaForMonth('Writer', 2026, 3, options))).toEqual([all[1], all[3]])
  })
})
