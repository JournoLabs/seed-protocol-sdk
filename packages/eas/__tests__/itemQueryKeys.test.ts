import { beforeEach, describe, expect, it } from 'vitest'
import type { GraphQLClient } from 'graphql-request'
import { getItemPropertiesFromEas, getItemVersionsFromEas } from '../src/api.js'
import { BaseEasClient } from '../src/EasClient/BaseEasClient.js'
import { DefaultQueryClient } from '../src/default/QueryClient.js'
import { BaseQueryClient } from '../src/QueryClient/BaseQueryClient.js'

const uid = (digit: string) => '0x' + digit.repeat(64)

/** `refUID.in` of each request that reached the indexer. */
let requested: string[][] = []

const fakeEasClient = {
  request: async (_doc: unknown, variables: any) => {
    const refUids: string[] = variables.where.refUID.in
    requested.push(refUids)
    const rows = refUids.map((refUID) => ({ id: `on-${refUID}`, refUID }))
    return { itemVersions: rows, itemProperties: rows }
  },
} as unknown as GraphQLClient

// The real query client shares a request between concurrent reads with the same key, so a key that
// leaves out a parameter returns another read's rows.
describe.each([
  {
    name: 'getItemVersionsFromEas',
    read: (uids: string[], excludeRevoked?: boolean) =>
      getItemVersionsFromEas({ seedUids: uids, excludeRevoked }),
  },
  {
    name: 'getItemPropertiesFromEas',
    read: (uids: string[], excludeRevoked?: boolean) =>
      getItemPropertiesFromEas({ versionUids: uids, excludeRevoked }),
  },
])('$name query key', ({ read }) => {
  beforeEach(() => {
    requested = []
    BaseEasClient.configure({ getEasClient: () => fakeEasClient })
    const queryClient = new DefaultQueryClient().getQueryClient()
    BaseQueryClient.configure({ getQueryClient: () => queryClient })
  })

  it('asks the indexer separately for different uids', async () => {
    const [a, b] = await Promise.all([read([uid('a')]), read([uid('b')])])

    expect(a.map((row) => row.refUID)).toEqual([uid('a')])
    expect(b.map((row) => row.refUID)).toEqual([uid('b')])
    expect(requested).toEqual([[uid('a')], [uid('b')]])
  })

  it('shares one request between reads of the same uids, in any order', async () => {
    await Promise.all([read([uid('a'), uid('b')]), read([uid('b'), uid('a')])])

    expect(requested).toHaveLength(1)
  })

  it('asks separately when excludeRevoked differs', async () => {
    await Promise.all([read([uid('a')], true), read([uid('a')], false)])

    expect(requested).toHaveLength(2)
  })
})
