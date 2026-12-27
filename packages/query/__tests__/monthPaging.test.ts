import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/bootstrap.js', () => ({
  initializeQueryPlatform: vi.fn().mockResolvedValue(undefined),
}))

import { BaseEasClient, BaseQueryClient, seedSchemaUid, ZERO_BYTES32 } from '@seedprotocol/eas'
import { createRemoteQueryDataSource, monthBoundsUnix } from '../src/source/remote'

/** Month listings against a fake EAS indexer that evaluates each request's `where`, `take` and `skip`. */
const { startTs, endTs } = monthBoundsUnix(2026, 11)

type Att = {
  id: string
  refUID: string
  schemaId: string
  attester: string
  timeCreated: number
  revoked: boolean
  revocationTime: number
  decodedDataJson: string
}

let attestations: Att[] = []
let requests = 0
let afterRequest: () => void = () => {}

const uid = (n: number) => '0x' + n.toString(16).padStart(64, '0')
const seed = (n: number, timeCreated: number): Att => ({
  id: uid(n),
  refUID: ZERO_BYTES32,
  schemaId: seedSchemaUid('bytes32 post'),
  attester: '0x' + '1'.repeat(40),
  timeCreated,
  revoked: false,
  revocationTime: 0,
  decodedDataJson: '',
})

/** A strict subset of the indexer's where semantics: unknown operators fail the test. */
const matches = (a: Record<string, any>, where: Record<string, any>): boolean =>
  Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return (cond as Record<string, any>[]).every((c) => matches(a, c))
    if ('equals' in cond) return a[key] === cond.equals
    if ('gte' in cond && 'lt' in cond) return a[key] >= cond.gte && a[key] < cond.lt
    throw new Error(`unsupported where ${key}: ${JSON.stringify(cond)}`)
  })

beforeEach(() => {
  attestations = []
  requests = 0
  afterRequest = () => {}
  BaseQueryClient.configure({
    getQueryClient: () => ({ fetchQuery: ({ queryFn }: { queryFn: () => unknown }) => queryFn() }),
  } as never)
  BaseEasClient.configure({
    getEasClient: () =>
      ({
        request: async (doc: any, { where, take, skip }: { where: Record<string, any>; take: number; skip: number }) => {
          if (doc.definitions[0].name.value !== 'GetSeedsLean') throw new Error('unexpected request')
          requests++
          const itemSeeds = attestations
            .filter((a) => matches(a, where))
            .sort((a, b) => b.timeCreated - a.timeCreated)
            .slice(skip, skip + take)
          afterRequest()
          return { itemSeeds }
        },
      }) as never,
  })
})

const listMonth = async () =>
  (await createRemoteQueryDataSource().listSeedsBySchemaNameForMonth('Post', 2026, 11)).map((s) => s.id)

describe('remote month listing', () => {
  it('lists every seed of a month that needs several requests, newest first and once each', async () => {
    // Three seeds a second, so pages end in the middle of a second.
    attestations = Array.from({ length: 2500 }, (_, i) => seed(i + 1, endTs - 1 - Math.floor(i / 3)))
    const expected = attestations.map((a) => a.id)
    attestations.push(seed(9001, startTs - 1), seed(9002, endTs))
    expect(await listMonth()).toEqual(expected)
  })

  it('lists more seeds from one second than a request returns', async () => {
    attestations = Array.from({ length: 1500 }, (_, i) => seed(i + 1, startTs + 60))
    attestations.push(seed(9001, startTs))
    expect((await listMonth()).sort()).toEqual(attestations.map((a) => a.id).sort())
  })

  it('misses no live seed when one already listed is revoked between requests', async () => {
    attestations = Array.from({ length: 1200 }, (_, i) => seed(i + 1, endTs - 1 - i))
    afterRequest = () => {
      attestations[0]!.revoked = true
    }
    const listed = await listMonth()
    expect(attestations.slice(1).filter((a) => !listed.includes(a.id))).toEqual([])
  })

  it('makes one request for a month under a page', async () => {
    attestations = [seed(1, startTs), seed(2, endTs - 1)]
    expect(await listMonth()).toEqual([uid(2), uid(1)])
    expect(requests).toBe(1)
  })
})
