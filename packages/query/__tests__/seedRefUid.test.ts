import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/bootstrap.js', () => ({
  initializeQueryPlatform: vi.fn().mockResolvedValue(undefined),
}))

import { BaseEasClient, BaseQueryClient, seedSchemaUid, ZERO_BYTES32 } from '@seedprotocol/eas'
import { createRemoteQueryDataSource, monthBoundsUnix } from '../src/source/remote'

/**
 * An Author seed and a Post's `author` relation property share the `bytes32 author` schema UID
 * (ADR 0008 §3). Only the seed has refUID zero; the property points at its Version.
 */
const AUTHOR_SCHEMA = seedSchemaUid('bytes32 author')
const AUTHOR_SEED = '0x' + 'a'.repeat(64)
const AUTHOR_PROPERTY = '0x' + 'c'.repeat(64)
const { startTs } = monthBoundsUnix(2026, 11)

const att = (id: string, refUID: string) => ({
  id,
  refUID,
  schemaId: AUTHOR_SCHEMA,
  attester: '0x' + '1'.repeat(40),
  timeCreated: startTs + 60,
  revoked: false,
  revocationTime: 0,
  decodedDataJson: '',
})
const ATTESTATIONS = [att(AUTHOR_SEED, ZERO_BYTES32), att(AUTHOR_PROPERTY, '0x' + 'b'.repeat(64))]

/** A strict subset of the indexer's where semantics: unknown operators fail the test. */
const matches = (a: Record<string, any>, where: Record<string, any>): boolean =>
  Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return (cond as Record<string, any>[]).every((c) => matches(a, c))
    if ('equals' in cond) return a[key] === cond.equals
    if ('in' in cond) return cond.in.includes(a[key])
    if ('gte' in cond && 'lt' in cond) return a[key] >= cond.gte && a[key] < cond.lt
    throw new Error(`unsupported where ${key}: ${JSON.stringify(cond)}`)
  })

const configure = () => {
  BaseQueryClient.configure({
    getQueryClient: () => ({ fetchQuery: ({ queryFn }: { queryFn: () => unknown }) => queryFn() }),
  } as never)
  BaseEasClient.configure({
    getEasClient: () =>
      ({
        request: async (doc: any, vars: { where: Record<string, any> }) => {
          if (doc.definitions[0].name.value !== 'GetSeedsLean') throw new Error('unexpected request')
          return { itemSeeds: ATTESTATIONS.filter((a) => matches(a, vars.where)) }
        },
      }) as never,
  })
}

describe('remote seed listings', () => {
  it('listSeedsBySchemaName leaves out a same-named relation property', async () => {
    configure()
    const seeds = await createRemoteQueryDataSource().listSeedsBySchemaName('Author', { limit: 10, skip: 0 })
    expect(seeds.map((s) => s.id)).toEqual([AUTHOR_SEED])
  })

  it('listSeedsBySchemaNameForMonth leaves out a same-named relation property', async () => {
    configure()
    const seeds = await createRemoteQueryDataSource().listSeedsBySchemaNameForMonth!('Author', 2026, 11)
    expect(seeds.map((s) => s.id)).toEqual([AUTHOR_SEED])
  })
})
