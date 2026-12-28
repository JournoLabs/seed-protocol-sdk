import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { and, eq, inArray } from 'drizzle-orm'
import { seedSchemaUid } from '@seedprotocol/eas'
import {
  setupTestEnvironment,
  teardownTestEnvironment,
  SETUP_HOOK_TIMEOUT_MS,
} from '../../test-utils/client-init'

/**
 * A device that only has the schema file, with `previousNames`, syncs items published before the
 * rename (ADR 0043): seeds under the model's earlier name, from any publisher, and List relations
 * whose EAS name holds it.
 */
type FakeAttestation = {
  id: string
  schemaId: string
  refUID: string
  attester: string
  timeCreated: number
  revoked: boolean
  revocationTime: number
  decodedDataJson: string
  schema: { schemaNames: { name: string }[] }
}

const fakeEas = vi.hoisted(() => ({
  modelSchemas: [] as { id: string; schema: string }[],
  seeds: [] as FakeAttestation[],
  versions: [] as FakeAttestation[],
  properties: [] as FakeAttestation[],
}))

// `@/eas` re-exports `@seedprotocol/eas` plus `getModelSchemasFromEas`, so the mock is built from
// the package. (Mocking these modules with importOriginal made this file hang while loading.)
vi.mock('@/eas', async () => {
  const actual = await import('@seedprotocol/eas')
  return {
    ...actual,
    getModelSchemasFromEas: async () => fakeEas.modelSchemas,
    getSeedsFromSchemaUids: async ({ schemaUids }: { schemaUids: string[] }) =>
      fakeEas.seeds.filter((s) => schemaUids.includes(s.schemaId)),
    getItemVersionsFromEas: async ({ seedUids }: { seedUids: string[] }) =>
      fakeEas.versions.filter((v) => seedUids.includes(v.refUID)),
    getItemPropertiesFromEas: async ({
      versionUids,
    }: {
      versionUids: string[]
    }) => fakeEas.properties.filter((p) => versionUids.includes(p.refUID)),
  }
})

// Keep the post-sync file download from reaching the network.
vi.mock('@/events/files/download', () => ({
  downloadAllFilesBinaryRequestHandler: async () => {},
  downloadTransactionIdWithDedupe: async () => false,
  scheduleBulkFilesDownloadFromEasSync: () => {},
}))

const ME = '0x1234567890123456789012345678901234567890'
const OTHER = '0x9999567890123456789012345678901234567890'
// The prefix ('rn') keeps these UIDs apart from the other sync test files'.
const uid = (byte: string) => '0x726e' + byte.repeat(30)
const ZERO_UID = '0x' + '0'.repeat(64)
const AUTHOR_SCHEMA = seedSchemaUid('bytes32 rn_author')
const WRITER_SCHEMA = seedSchemaUid('bytes32 rn_writer')
const BOOK_SCHEMA = seedSchemaUid('bytes32 rn_book')
const mine = uid('1a')
const theirs = uid('1b')
const renamed = uid('1c')
const oldBook = uid('2a')
const editedBook = uid('2b')
const editedBookVersion = uid('3e')
const oldList = uid('4d')
const editorsList = uid('4e')
const replacedList = uid('4f')
const newestList = uid('5a')

const attestation = (id: string, refUID: string, schemaId: string, name: string, attester: string, timeCreated: number, json = '') => ({
  id, schemaId, refUID, attester, timeCreated, revoked: false, revocationTime: 0, decodedDataJson: json,
  schema: { schemaNames: [{ name }] },
})
const property = (id: string, version: string, type: string, name: string, value: unknown, attester: string, time: number) =>
  attestation(id, version, seedSchemaUid(`${type} ${name}`), name, attester, time, JSON.stringify([{ value: { name, value, type } }]))

describe('runSyncFromEas: a renamed model (ADR 0043)', () => {
  beforeAll(async () => {
    await setupTestEnvironment({ testFileUrl: import.meta.url, timeout: SETUP_HOOK_TIMEOUT_MS })
    const { importJsonSchema } = await import('@/imports/json')
    await importJsonSchema({
      contents: JSON.stringify({
        name: 'sync-renamed-model-test',
        models: {
          RnWriter: { previousNames: ['RnAuthor'], properties: { name: { type: 'Text' } } },
          RnBook: {
            properties: {
              title: { type: 'Text' },
              authors: { type: 'List', ref: 'RnWriter' },
              editorsInChief: { type: 'List', ref: 'RnWriter' },
            },
          },
        },
      }),
    })
    const { Model } = await import('@/Model/Model')
    await vi.waitFor(
      () => expect(Model.findByModelType('rn_book')?.properties?.map((p) => p.name)).toEqual(expect.arrayContaining(['authors', 'editorsInChief'])),
      { timeout: 15_000 },
    )

    fakeEas.modelSchemas = [
      { id: AUTHOR_SCHEMA, schema: 'bytes32 rn_author' },
      { id: WRITER_SCHEMA, schema: 'bytes32 rn_writer' },
      { id: BOOK_SCHEMA, schema: 'bytes32 rn_book' },
    ]
    fakeEas.seeds = [
      attestation(mine, ZERO_UID, AUTHOR_SCHEMA, 'rn_author', ME, 7_000),
      attestation(theirs, ZERO_UID, AUTHOR_SCHEMA, 'rn_author', OTHER, 7_001),
      attestation(renamed, ZERO_UID, WRITER_SCHEMA, 'rn_writer', ME, 7_002),
      attestation(oldBook, ZERO_UID, BOOK_SCHEMA, 'rn_book', OTHER, 7_003),
      attestation(editedBook, ZERO_UID, BOOK_SCHEMA, 'rn_book', ME, 7_004),
    ]
    fakeEas.versions = [
      attestation(uid('3a'), mine, uid('cf'), 'version', ME, 7_010),
      attestation(uid('3b'), theirs, uid('cf'), 'version', OTHER, 7_011),
      attestation(uid('3c'), renamed, uid('cf'), 'version', ME, 7_012),
      attestation(uid('3d'), oldBook, uid('cf'), 'version', OTHER, 7_013),
      attestation(editedBookVersion, editedBook, uid('cf'), 'version', ME, 7_014),
    ]
    fakeEas.properties = [
      property(uid('4a'), uid('3a'), 'string', 'name', 'Ada', ME, 7_020),
      property(uid('4b'), uid('3b'), 'string', 'name', 'Grace', OTHER, 7_021),
      property(uid('4c'), uid('3c'), 'string', 'name', 'Lin', ME, 7_022),
      property(oldList, uid('3d'), 'bytes32[]', 'author_rn_author_ids', [mine, theirs], OTHER, 7_023),
      property(editorsList, uid('3d'), 'bytes32[]', 'editors_in_chief_rn_author_ids', [theirs], OTHER, 7_024),
      // A patch publish after the rename: two List schemas of one property on one Version.
      property(newestList, editedBookVersion, 'bytes32[]', 'author_rn_writer_ids', [renamed], ME, 7_030),
      property(replacedList, editedBookVersion, 'bytes32[]', 'author_rn_author_ids', [mine], ME, 7_025),
    ]

    const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
    await runSyncFromEas({ addresses: [ME, OTHER] })
  }, SETUP_HOOK_TIMEOUT_MS)

  afterAll(async () => {
    await teardownTestEnvironment()
  })

  const db = async () => (await import('@/db/Db/BaseDb')).BaseDb.getAppDb()

  it("stores seeds of both names as the model's, each under its own EAS schema", async () => {
    const { seeds } = await import('@/seedSchema')
    const rows = await (await db()).select().from(seeds).where(inArray(seeds.uid, [mine, theirs, renamed]))
    expect(Object.fromEntries(rows.map((r: any) => [r.uid, [r.type, r.schemaUid]]))).toEqual({
      [mine]: ['rn_writer', AUTHOR_SCHEMA],
      [theirs]: ['rn_writer', AUTHOR_SCHEMA],
      [renamed]: ['rn_writer', WRITER_SCHEMA],
    })
  })

  it("records only the current name's schema as the model's, which new items publish under", async () => {
    const { models, modelUids } = await import('@/seedSchema')
    const rows = await (await db())
      .select({ uid: modelUids.uid })
      .from(modelUids)
      .innerJoin(models, eq(models.id, modelUids.modelId))
      .where(eq(models.name, 'RnWriter'))
    expect(rows).toEqual([{ uid: WRITER_SCHEMA }])
  })

  it('lists them all, and opens one published under the earlier name', async () => {
    const { Item } = await import('@/Item/Item')
    const listed = await Item.all('RnWriter', undefined, { includeEas: true } as any)
    expect(listed.map((item) => item.seedUid).sort()).toEqual([mine, renamed, theirs].sort())
    const item = (await Item.find({ modelName: 'RnWriter', seedUid: theirs }))!
    expect(item.modelName).toBe('RnWriter')
    await vi.waitFor(() => expect((item as any).name).toBe('Grace'))
  })

  it('stores Lists attested under the earlier name as their own property', async () => {
    const { metadata, properties, models } = await import('@/seedSchema')
    const appDb = await db()
    const props = await appDb
      .select({ id: properties.id, name: properties.name })
      .from(properties)
      .innerJoin(models, eq(models.id, properties.modelId))
      .where(and(eq(models.name, 'RnBook')))
    const keyOf = new Map(props.map((p: any) => [p.id, p.name]))
    const rows = await appDb
      .select()
      .from(metadata)
      .where(inArray(metadata.uid, [oldList, editorsList, replacedList, newestList]))
    expect(Object.fromEntries(rows.map((r: any) => [r.uid, keyOf.get(r.propertyId)]))).toEqual({
      [oldList]: 'authors',
      [editorsList]: 'editorsInChief',
      [replacedList]: 'authors',
      [newestList]: 'authors',
    })
  })

  it('reads the newest List of a Version attested under both names', async () => {
    const { currentPropertyRow } = await import('@/db/read/currentPropertyRow')
    const row = (seedUid: string) => currentPropertyRow({ seedUid }, { propertyName: 'authors', modelName: 'RnBook', seedUid } as any)
    expect(JSON.parse((await row(editedBook))!.propertyValue!)).toEqual([renamed])
    expect(JSON.parse((await row(oldBook))!.propertyValue!)).toEqual([mine, theirs])
  })
})
