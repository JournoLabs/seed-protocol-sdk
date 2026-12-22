import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  createEasGraphQLClient,
  ensureEasPlatform,
  getEasEndpoint,
  getEasSchemaUidForExactDefinition,
  getSeedsByUidsFromEas,
  resetSchemaUidCaches,
  seedSchemaUid,
} from '@seedprotocol/eas'
import { assertNoBlockedRequests, liveNetworkAllowed } from '../test-utils/networkGuard'
import { DEFAULT_EAS_INDEXER_URL, REGISTERED_SCHEMAS } from '../test-utils/localEasIndexer'

// The stand-in is off when live network tests are on.
describe.skipIf(liveNetworkAllowed())('local EAS indexer (test-utils/localEasIndexer.ts)', () => {
  beforeAll(() => ensureEasPlatform())
  afterEach(() => resetSchemaUidCaches())

  it('answers at the production default endpoint, which tests still run on', () => {
    expect(getEasEndpoint()).toBe(DEFAULT_EAS_INDEXER_URL)
  })

  it('lists each schema under the UID Seed derives from its definition', () => {
    for (const [definition, uid] of Object.entries(REGISTERED_SCHEMAS)) {
      expect(seedSchemaUid(definition), definition).toBe(uid)
    }
  })

  it('finds a registered schema and not an unregistered one', async () => {
    expect(await getEasSchemaUidForExactDefinition('string title')).toBe(REGISTERED_SCHEMAS['string title'])
    expect(await getEasSchemaUidForExactDefinition('string not_registered_anywhere')).toBeUndefined()
  })

  it('has no attestations', async () => {
    expect(await getSeedsByUidsFromEas({ uids: ['0x' + '1'.repeat(64)] })).toEqual([])
  })

  it.each([
    ['a schema filter it does not implement', 'query Q($where: SchemaWhereInput!) { schemata(where: $where) { id } }', { where: { schema: { contains: 'x' } } }],
    ['another list', 'query Q { timestamps { id } }', {}],
  ])('fails the test on %s', async (_name, query, variables) => {
    await expect(createEasGraphQLClient(DEFAULT_EAS_INDEXER_URL).request(query, variables)).rejects.toThrow(
      "localEasIndexer.ts doesn't answer",
    )
    // What the setup files' afterEach calls; it also clears the record, so this test passes.
    expect(() => assertNoBlockedRequests('here')).toThrow("localEasIndexer.ts doesn't answer")
  })
})
