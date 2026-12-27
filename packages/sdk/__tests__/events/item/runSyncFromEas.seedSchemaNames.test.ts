import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { print } from 'graphql'
import { BaseEasClient, VERSION_SCHEMA_UID, resetSchemaNamesCache, seedSchemaUid } from '@seedprotocol/eas'
import {
  setupTestEnvironment,
  teardownTestEnvironment,
  SETUP_HOOK_TIMEOUT_MS,
} from '../../test-utils/client-init'

/**
 * The seeds sync stores, read through the real `@seedprotocol/eas` functions. The fake indexer
 * returns a schema's attested names only to a query that selects them, and those names are wrong on
 * purpose: a stored seed's model name comes from its schema's definition (ADR 0035).
 */

// Keep the post-sync file download from reaching the network.
vi.mock('@/events/files/download', () => ({
  downloadAllFilesBinaryRequestHandler: async () => {},
  downloadTransactionIdWithDedupe: async () => false,
  scheduleBulkFilesDownloadFromEasSync: () => {},
}))

const SYNCED_ADDRESS = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
const OTHER_ADDRESS = '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359'
const uid = (byte: string) => '0x' + byte.repeat(32)
const AUTHOR_SCHEMA_UID = seedSchemaUid('bytes32 author')

type Row = Record<string, any>

const attestation = (id: string, schemaId: string, refUID: string, attester: string, timeCreated: number): Row => ({
  id,
  decodedDataJson: '[]',
  attester,
  refUID,
  revoked: false,
  revocationTime: 0,
  schemaId,
  timeCreated,
  isOffchain: false,
})

/** A strict subset of the indexer's where semantics: unknown operators fail the test. */
const matches = (row: Row, where: Record<string, any>): boolean =>
  Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return (cond as Record<string, any>[]).every((c) => matches(row, c))
    if (key === 'OR') return (cond as Record<string, any>[]).some((c) => matches(row, c))
    if ('equals' in cond) return row[key] === cond.equals
    if ('in' in cond) return cond.in.includes(row[key])
    if ('notIn' in cond) return !cond.notIn.includes(row[key])
    throw new Error(`unsupported where ${key}: ${JSON.stringify(cond)}`)
  })

describe('runSyncFromEas: seed schema names', () => {
  let modelName = ''
  let modelSchema = ''
  let modelSchemaUid = ''
  const seedRequests: string[] = []
  const synced = uid('a1')
  const related = uid('b1')
  let seedAttestations: Row[] = []

  beforeAll(async () => {
    await setupTestEnvironment({ testFileUrl: import.meta.url, timeout: SETUP_HOOK_TIMEOUT_MS })

    const { getModelSchemas } = await import('@/db/read/getModelSchemas')
    const { schemaStringToModelRecord } = await getModelSchemas()
    modelSchema = [...schemaStringToModelRecord.keys()][0]!
    modelName = modelSchema.replace(/^bytes32 /, '')
    modelSchemaUid = seedSchemaUid(modelSchema)

    seedAttestations = [
      attestation(synced, modelSchemaUid, uid('00'), SYNCED_ADDRESS, 1_000),
      // Another account's seed, so only the related-seed request finds it.
      attestation(related, modelSchemaUid, uid('00'), OTHER_ADDRESS, 1_010),
    ]
    const versions = [
      attestation(uid('a2'), VERSION_SCHEMA_UID, synced, SYNCED_ADDRESS, 1_001),
      attestation(uid('b2'), VERSION_SCHEMA_UID, related, OTHER_ADDRESS, 1_011),
    ]
    const properties = [
      {
        ...attestation(uid('a3'), AUTHOR_SCHEMA_UID, uid('a2'), SYNCED_ADDRESS, 1_002),
        decodedDataJson: JSON.stringify([{ value: { name: 'author_id', value: related, type: 'bytes32' } }]),
      },
    ]

    const request = async (document: any, { where }: { where: Record<string, any> }) => {
      const text = print(document)
      const select = (rows: Row[]) =>
        rows
          .filter((row) => matches(row, where))
          .map((row) =>
            text.includes('schemaNames') ? { ...row, schema: { schemaNames: [{ name: 'attested by anyone' }] } } : row,
          )
      if (text.includes('schemata(')) {
        const schema = { id: modelSchemaUid, schema: modelSchema }
        return { schemas: matches(schema, where) ? [{ ...schema, schemaNames: [] }] : [] }
      }
      if (text.includes('itemSeeds:')) {
        seedRequests.push(text)
        return { itemSeeds: select(seedAttestations) }
      }
      if (text.includes('itemVersions:')) return { itemVersions: select(versions) }
      if (text.includes('itemProperties:')) return { itemProperties: select(properties) }
      throw new Error(`Unexpected EAS request: ${text}`)
    }
    vi.spyOn(BaseEasClient, 'getEasClient').mockReturnValue({ request } as any)
    resetSchemaNamesCache()

    const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
    await runSyncFromEas({ addresses: [SYNCED_ADDRESS] })
  }, SETUP_HOOK_TIMEOUT_MS)

  afterAll(async () => {
    vi.restoreAllMocks()
    resetSchemaNamesCache()
    await teardownTestEnvironment()
  })

  it.each([
    ['a synced seed', synced],
    ["a related seed from another account", related],
  ])('stores %s with the name its schema definition gives', async (_label, seedUid) => {
    const { BaseDb } = await import('@/db/Db/BaseDb')
    const { seeds } = await import('@/seedSchema')
    const rows = await BaseDb.getAppDb().select().from(seeds).where(eq(seeds.uid, seedUid))

    const sent = seedAttestations.find((row) => row.id === seedUid)!
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      type: modelName,
      schemaUid: modelSchemaUid,
      publisher: sent.attester.toLowerCase(),
      attestationCreatedAt: sent.timeCreated * 1000,
      revokedAt: null,
    })
    expect(JSON.parse(rows[0]!.attestationRaw!)).toEqual({
      ...sent,
      schema: { schemaNames: [{ name: modelName }] },
    })
  })

  it('does not ask the indexer for the names attested onto the schema', () => {
    expect(seedRequests).toHaveLength(2)
    for (const text of seedRequests) expect(text).not.toContain('schemaNames')
  })
})
