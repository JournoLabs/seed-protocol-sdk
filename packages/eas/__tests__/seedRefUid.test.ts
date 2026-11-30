import { beforeEach, describe, expect, it } from 'vitest'
import type { GraphQLClient } from 'graphql-request'
import {
  getSeedsBySchemaName,
  getSeedsByUidsFromEas,
  getSeedsFromSchemaUids,
  resetSchemaNamesCache,
} from '../src/api.js'
import { BaseEasClient } from '../src/EasClient/BaseEasClient.js'
import { BaseQueryClient } from '../src/QueryClient/BaseQueryClient.js'
import { ZERO_BYTES32 } from '../src/constants.js'
import { isSeedAttestation } from '../src/seedAttestation.js'
import { seedSchemaUid } from '../src/seedSchemaUid.js'

/**
 * An Author seed and a Post's `author` relation property are both attested under `bytes32 author`
 * (ADR 0008 §3). Only the seed has refUID zero; the property points at its Version.
 */
const AUTHOR_SCHEMA = seedSchemaUid('bytes32 author')
const ATTESTER = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
const AUTHOR_SEED = '0x' + 'a'.repeat(64)
const POST_VERSION = '0x' + 'b'.repeat(64)
const AUTHOR_PROPERTY = '0x' + 'c'.repeat(64)

const att = (id: string, refUID: string) => ({
  id,
  schemaId: AUTHOR_SCHEMA,
  attester: ATTESTER,
  refUID,
  decodedDataJson: '',
  timeCreated: 100,
  revoked: false,
  revocationTime: 0,
})

const ATTESTATIONS = [att(AUTHOR_SEED, ZERO_BYTES32), att(AUTHOR_PROPERTY, POST_VERSION)]

/** A strict subset of the indexer's where semantics: unknown operators fail the test. */
const matches = (a: Record<string, any>, where: Record<string, any>): boolean =>
  Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return (cond as Record<string, any>[]).every((c) => matches(a, c))
    if ('equals' in cond) return a[key] === cond.equals
    if ('in' in cond) return cond.in.includes(a[key])
    throw new Error(`unsupported where ${key}: ${JSON.stringify(cond)}`)
  })

const fakeEasClient = {
  request: async (doc: any, variables: any) => {
    const operation = doc.definitions[0].name.value as string
    if (operation === 'GetSchemas') {
      const ids: string[] = variables.where.id.in
      return { schemas: ids.filter((id) => id === AUTHOR_SCHEMA).map((id) => ({ id, schema: 'bytes32 author', schemaNames: [] })) }
    }
    return { itemSeeds: ATTESTATIONS.filter((a) => matches(a, variables.where)) }
  },
} as unknown as GraphQLClient

describe('seeds are attestations with refUID zero', () => {
  beforeEach(() => {
    resetSchemaNamesCache()
    BaseQueryClient.configure({
      getQueryClient: () => ({
        fetchQuery: ({ queryFn }) => queryFn(),
        getQueryData: () => undefined,
        removeQueries: async () => {},
      }),
    })
    BaseEasClient.configure({ getEasClient: () => fakeEasClient })
  })

  it('getSeedsBySchemaName leaves out a same-named relation property', async () => {
    const seeds = await getSeedsBySchemaName('Author', 10)
    expect(seeds.map((s) => s.id)).toEqual([AUTHOR_SEED])
  })

  it('getSeedsFromSchemaUids leaves out a same-named relation property', async () => {
    const seeds = await getSeedsFromSchemaUids({ schemaUids: [AUTHOR_SCHEMA], addresses: [ATTESTER] })
    expect(seeds.map((s) => s.id)).toEqual([AUTHOR_SEED])
  })

  it('getSeedsByUidsFromEas returns nothing for a property UID', async () => {
    const seeds = await getSeedsByUidsFromEas({ uids: [AUTHOR_SEED, AUTHOR_PROPERTY] })
    expect(seeds.map((s) => s.id)).toEqual([AUTHOR_SEED])
  })

  it('isSeedAttestation accepts zero in any length and rejects a reference', () => {
    expect(isSeedAttestation({ refUID: ZERO_BYTES32 })).toBe(true)
    expect(isSeedAttestation({ refUID: '0x0' })).toBe(true)
    expect(isSeedAttestation({ refUID: POST_VERSION })).toBe(false)
    expect(isSeedAttestation({ refUID: '0x' + '0'.repeat(63) + '1' })).toBe(false)
  })
})
