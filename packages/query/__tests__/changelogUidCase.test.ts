import { afterEach, describe, expect, it, vi } from 'vitest'
import { BaseEasClient, BaseQueryClient, VERSION_SCHEMA_UID } from '@seedprotocol/eas'
import { assembleSeedChangelog } from '../src/assembleChangelog'

vi.mock('../src/bootstrap.js', () => ({
  initializeQueryPlatform: vi.fn().mockResolvedValue(undefined),
}))

const OWNER = '0x' + '1'.repeat(40)
const POST = '0x' + 'ab'.repeat(32)
const VERSION = '0x' + 'cd'.repeat(32)

const attestation = (id: string, refUID: string, schemaId: string, timeCreated: number, decodedDataJson = '') => ({
  id,
  refUID,
  schemaId,
  attester: OWNER,
  timeCreated,
  revoked: false,
  decodedDataJson,
})

/** Matches uids by exact string, as the indexer does. */
const has = (cond: { in?: string[]; equals?: string } | undefined, value: string) =>
  !cond || (cond.in ? cond.in.includes(value) : cond.equals === undefined || cond.equals === value)

const seeds = [attestation(POST, '0x' + '0'.repeat(64), '0xschema-post', 10)]
const versions = [attestation(VERSION, POST, VERSION_SCHEMA_UID, 11)]
const properties = [
  attestation(
    '0xp1',
    VERSION,
    '0xschema-title',
    12,
    JSON.stringify([{ value: { name: 'title', value: 'Mine', type: 'string' } }]),
  ),
]

describe('assembleSeedChangelog', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('gives the same answer for a uid in either case', async () => {
    vi.spyOn(BaseQueryClient, 'getQueryClient').mockReturnValue({
      fetchQuery: ({ queryFn }: { queryFn: () => unknown }) => queryFn(),
    } as never)
    vi.spyOn(BaseEasClient, 'getEasClient').mockReturnValue({
      request: async (_doc: unknown, { where }: { where: any }) => {
        const read = (rows: typeof seeds) => rows.filter((r) => has(where.id, r.id) && has(where.refUID, r.refUID))
        return { itemSeeds: read(seeds), itemVersions: read(versions), itemProperties: read(properties) }
      },
    } as never)

    const lower = await assembleSeedChangelog(POST)
    expect(lower.latestVersionUid).toBe(VERSION)
    expect(lower.changelog.length).toBeGreaterThan(0)
    expect(await assembleSeedChangelog(`0x${POST.slice(2).toUpperCase()}`)).toEqual(lower)
  })
})
