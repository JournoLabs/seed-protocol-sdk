/** Renaming a model: every item follows it, and its earlier names stay its own (ADR 0043). */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import { seedSchemaUid } from '@seedprotocol/eas'
import { BaseDb } from '@/db/Db/BaseDb'
import {
  metadata,
  models,
  modelUids,
  pendingWrites,
  properties as propertiesTable,
  publishAttempts,
  schemas,
  seeds,
  versions,
} from '@/seedSchema'
import { Model } from '@/Model/Model'
import { ModelNameRetiredError } from '@/Model/errors'
import { ModelProperty } from '@/ModelProperty/ModelProperty'
import { Schema } from '@/Schema/Schema'
import { BaseFileManager } from '@/helpers/FileManager/BaseFileManager'
import { writeModelToDb } from '@/helpers/db'
import { Item } from '@/Item/Item'
import { getPublishGraph } from '@/db/read/publishGraph'
import { recordPublishRequests } from '@/db/write/recordPublishRequests'
import { importJsonSchema } from '@/imports/json'
import { generateId } from '@/helpers'
import { setupTestEnvironment, teardownTestEnvironment, SETUP_HOOK_TIMEOUT_MS } from '../../test-utils/client-init'

const PUBLISHER = '0x1234567890123456789012345678901234567890'
const AUTHOR_UID = '0x' + 'a'.repeat(64)
const randomUid = () =>
  '0x' + Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join('')
const db = () => BaseDb.getAppDb()!

type FileModels = Record<string, { id?: string; previousNames?: unknown; properties: Record<string, unknown> }>

const newSchema = () => {
  const key = generateId()
  const ids = { schema: `s${key}`, model: `m${key}`, name: `p${key}` }
  const schemaName = `Rename ${key}`
  const model = (previousNames?: unknown) => ({
    id: ids.model,
    ...(previousNames ? { previousNames } : {}),
    properties: { name: { id: ids.name, type: 'Text' } },
  })
  const applyModels = (version: number, models: FileModels) =>
    importJsonSchema(
      {
        contents: JSON.stringify({
          $schema: 'https://seedprotocol.io/schemas/data-model/v1',
          version,
          id: ids.schema,
          metadata: { name: schemaName, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
          models,
          enums: {},
          migrations: [],
        }),
      },
      version,
    )
  const apply = (version: number, modelName: string, previousNames?: string[]) =>
    applyModels(version, { [modelName]: model(previousNames) })
  return { ids, schemaName, model, apply, applyModels }
}

const createDraft = async (modelName: string, schemaName: string) => {
  const item = await Item.create({ modelName, schemaName, name: 'Ada' } as any)
  await vi.waitFor(async () => expect(await db().select().from(versions).where(eq(versions.seedLocalId, item.seedLocalId))).toHaveLength(1))
  await db().update(seeds).set({ schemaUid: AUTHOR_UID }).where(eq(seeds.localId, item.seedLocalId))
  return item
}
const publish = async (seedLocalId: string) => db().update(seeds).set({ uid: randomUid() }).where(eq(seeds.localId, seedLocalId))
/** With `schemaName`, only items that have a model id: synced ones have none. */
const listed = async (modelName: string, schemaName?: string) =>
  (await Item.all(modelName, undefined, { schemaName, includeEas: true } as any)).map((item) => item.seedLocalId).sort()
const rowName = async (modelFileId: string) =>
  (await db().select({ name: models.name }).from(models).where(eq(models.schemaFileId, modelFileId)))[0]?.name
const schemaRowId = async (id: string) =>
  (await db().select({ id: schemas.id }).from(schemas).where(eq(schemas.schemaFileId, id)))[0].id as number
const previousNames = async (modelFileId: string) =>
  (await db().select({ names: models.previousNames }).from(models).where(eq(models.schemaFileId, modelFileId)))[0]?.names
/** An item synced from EAS: published, and with no model id. */
const insertSynced = async (type: string) => {
  const localId = generateId()
  await db().insert(seeds).values({ localId, uid: randomUid(), type, schemaUid: AUTHOR_UID })
  await db().insert(versions).values({ localId: generateId(), seedLocalId: localId, uid: randomUid(), seedType: type })
  return localId
}
const renameTo = async (modelFileId: string, name: string) => {
  const model = (await Model.find({ modelFileId }))!
  model.modelName = name
  await vi.waitFor(async () => expect(await rowName(modelFileId)).toBe(name))
  return model
}
const collectWarnings = async (run: () => Promise<unknown>): Promise<string[]> => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await run()
    return warn.mock.calls.map((call) => call.join(' '))
  } finally {
    warn.mockRestore()
  }
}
const types = async (seedLocalId: string) => ({
  seed: (await db().select({ type: seeds.type, schemaUid: seeds.schemaUid }).from(seeds).where(eq(seeds.localId, seedLocalId)))[0],
  versions: (await db().select({ t: versions.seedType }).from(versions).where(eq(versions.seedLocalId, seedLocalId))).map((r: any) => r.t),
  metadata: [...new Set((await db().select({ t: metadata.modelType }).from(metadata).where(eq(metadata.seedLocalId, seedLocalId))).map((r: any) => r.t))],
})

describe('renaming a model that has items', () => {
  beforeAll(async () => {
    await setupTestEnvironment({ testFileUrl: import.meta.url, timeout: SETUP_HOOK_TIMEOUT_MS })
  }, SETUP_HOOK_TIMEOUT_MS)
  afterAll(async () => {
    await teardownTestEnvironment()
  })

  it('moves drafts to the new name and forgets the old EAS schema', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RnAuthor')
    const item = await createDraft('RnAuthor', schemaName)
    const [row] = await db().select().from(models).where(eq(models.schemaFileId, ids.model))
    await db().insert(modelUids).values({ modelId: row.id, uid: AUTHOR_UID })
    const model = (await Model.find({ modelFileId: ids.model }))!

    model.modelName = 'RnWriter'
    await vi.waitFor(async () => expect(await rowName(ids.model)).toBe('RnWriter'))

    expect(await types(item.seedLocalId)).toEqual({
      seed: { type: 'rn_writer', schemaUid: null },
      versions: ['rn_writer'],
      metadata: ['rn_writer'],
    })
    expect(await listed('RnWriter', schemaName)).toEqual([item.seedLocalId])
    expect(await db().select().from(modelUids).where(eq(modelUids.modelId, row.id))).toEqual([])
    await vi.waitFor(() => expect(item.getService().getSnapshot().context.modelName).toBe('RnWriter'))
  })

  it('moves an item whose create is still queued', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RqAuthor')
    const model = (await Model.find({ modelFileId: ids.model }))!
    const opId = generateId()
    const seedLocalId = generateId()
    // `create` ops are drained as soon as they are appended; hold this one back until after the rename
    await db().insert(pendingWrites).values({
      opId,
      seedLocalId,
      kind: 'create',
      status: 'pending',
      createdAt: Date.now(),
      value: JSON.stringify({
        modelName: 'RqAuthor',
        seed: { type: 'rq_author', modelFileId: ids.model, fields: { schemaUid: AUTHOR_UID } },
        rows: [],
      }),
    })

    model.modelName = 'RqWriter'
    await vi.waitFor(async () => expect(await rowName(ids.model)).toBe('RqWriter'))

    const [op] = await db().select().from(pendingWrites).where(eq(pendingWrites.opId, opId))
    if (op?.status === 'pending') {
      expect(JSON.parse(op.value!)).toMatchObject({
        modelName: 'RqWriter',
        seed: { type: 'rq_writer', fields: { schemaUid: null } },
      })
      await db().delete(pendingWrites).where(eq(pendingWrites.opId, opId))
    } else {
      expect((await types(seedLocalId)).seed).toEqual({ type: 'rq_writer', schemaUid: null })
    }
  })

  it('moves published and synced items, which keep their EAS schema', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RpAuthor')
    const published = await createDraft('RpAuthor', schemaName)
    await publish(published.seedLocalId)
    const withoutSchemaUid = await createDraft('RpAuthor', schemaName)
    await publish(withoutSchemaUid.seedLocalId)
    await db().update(seeds).set({ schemaUid: null }).where(eq(seeds.localId, withoutSchemaUid.seedLocalId))
    const synced = await insertSynced('rp_author')

    const model = await renameTo(ids.model, 'RpWriter')
    await vi.waitFor(() => expect(published.modelName).toBe('RpWriter'))

    expect(model.lastSaveError).toBeUndefined()
    expect(await previousNames(ids.model)).toEqual(['RpAuthor'])
    expect(await types(published.seedLocalId)).toEqual({
      seed: { type: 'rp_writer', schemaUid: AUTHOR_UID },
      versions: ['rp_writer'],
      metadata: ['rp_writer'],
    })
    expect((await types(withoutSchemaUid.seedLocalId)).seed.schemaUid).toBe(seedSchemaUid('bytes32 rp_author'))
    expect(await types(synced)).toMatchObject({ seed: { type: 'rp_writer', schemaUid: AUTHOR_UID }, versions: ['rp_writer'] })
    expect(await listed('RpWriter')).toEqual(
      [published.seedLocalId, withoutSchemaUid.seedLocalId, synced].sort(),
    )
  })

  it('keeps the EAS schema of an item that is being published', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RtAuthor')
    const item = await createDraft('RtAuthor', schemaName)
    await db().insert(publishAttempts).values({
      id: generateId(), seedLocalId: item.seedLocalId, seedLocalIds: JSON.stringify([item.seedLocalId]),
      step: 'multiPublish', status: 'sending', requests: '[]', sender: '0x1', attester: '0x1', chainId: 1,
      createdAt: Date.now(), updatedAt: Date.now(),
    })
    await renameTo(ids.model, 'RtWriter')
    expect((await types(item.seedLocalId)).seed).toEqual({ type: 'rt_writer', schemaUid: AUTHOR_UID })
  })

  it("leaves synced items alone when another schema's model has the old name", async () => {
    const renamed = newSchema()
    const other = newSchema()
    await renamed.apply(1, 'RsAuthor')
    await other.apply(1, 'RsAuthor')
    const synced = await insertSynced('rs_author')
    await renameTo(renamed.ids.model, 'RsWriter')
    expect((await types(synced)).seed.type).toBe('rs_author')
  })

  it('renames back, and through several names', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RbAuthor')
    const item = await createDraft('RbAuthor', schemaName)
    await publish(item.seedLocalId)
    await renameTo(ids.model, 'RbWriter')
    await renameTo(ids.model, 'RbEditor')
    expect(await previousNames(ids.model)).toEqual(['RbAuthor', 'RbWriter'])
    await renameTo(ids.model, 'RbAuthor')
    expect(await previousNames(ids.model)).toEqual(['RbWriter', 'RbEditor'])
    expect((await types(item.seedLocalId)).seed).toEqual({ type: 'rb_author', schemaUid: AUTHOR_UID })
    expect(await listed('RbAuthor', schemaName)).toEqual([item.seedLocalId])
  })

  it('refuses an earlier name of another model, and keeps the stored name', async () => {
    const { ids, schemaName, model, applyModels } = newSchema()
    const bookId = generateId()
    await applyModels(1, { RvAuthor: model(), RvBook: { id: bookId, properties: {} } })
    await renameTo(ids.model, 'RvWriter')

    await expect(Model.create('RvAuthor', schemaName)).rejects.toMatchObject({ message: expect.stringContaining('RvWriter') })
    await expect(
      Model.create('RvAuthor', schemaName, { properties: { name: { dataType: 'Text' } } }),
    ).rejects.toMatchObject({ message: expect.stringContaining('RvWriter') })
    await expect(
      writeModelToDb(generateId(), { modelName: 'RvAuthor', schemaId: await schemaRowId(ids.schema) }),
    ).rejects.toBeInstanceOf(ModelNameRetiredError)

    const book = (await Model.find({ modelFileId: bookId }))!
    book.modelName = 'RvNovel'
    book.modelName = 'RvAuthor'
    await vi.waitFor(() => expect(book.lastSaveError).toBeInstanceOf(ModelNameRetiredError))
    expect(book.lastSaveError).toMatchObject({ modelName: 'RvAuthor', heldBy: 'RvWriter' })
    expect(await rowName(bookId)).toBe('RvNovel')
    expect(book.modelName).toBe('RvNovel')
    expect(Model.getByName('RvNovel', schemaName)?.id).toBe(bookId)
    expect(Model.getByName('RvAuthor', schemaName)).toBeUndefined()
  })

  it('saveNewVersion after only a rename writes a version with the earlier name', async () => {
    const { ids, schemaName, model, applyModels } = newSchema()
    const bookId = generateId()
    await applyModels(1, {
      RwAuthor: model(),
      RwBook: { id: bookId, properties: { author: { id: generateId(), type: 'Relation', model: 'RwAuthor' } } },
    })
    const schema = (await Schema.find({ schemaName }))!
    const writer = (await Model.find({ modelFileId: ids.model }))!
    writer.modelName = 'RwWriter'
    const saved = JSON.parse(await BaseFileManager.readFileAsString(await schema.saveNewVersion()))

    expect(saved.version).toBe(2)
    expect(saved.models.RwWriter).toMatchObject({ id: ids.model, previousNames: ['RwAuthor'] })
    expect(Object.keys(saved.models).sort()).toEqual(['RwBook', 'RwWriter'])
    expect(saved.models.RwBook.properties.author.model).toBe('RwWriter')
    expect(await schema.saveNewVersion()).toBe('')
    expect((await db().select({ name: models.name }).from(models).where(eq(models.name, 'RwAuthor')))).toEqual([])
  })

  it('saveNewVersion clears a property edit made before the rename', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RcAuthor')
    const schema = (await Schema.find({ schemaName }))!
    const property = (await ModelProperty.find({ propertyFileId: ids.name }))!
    property.name = 'fullName'
    await vi.waitFor(() => expect(schema.getService().getSnapshot().context._editedProperties?.size).toBeGreaterThan(0))
    await renameTo(ids.model, 'RcWriter')
    await schema.saveNewVersion()
    const [row] = await db().select().from(propertiesTable).where(eq(propertiesTable.schemaFileId, ids.name))
    expect(row).toMatchObject({ isEdited: false, name: 'fullName' })
  })

  it('a restart before the version is saved keeps the rename', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RrAuthor')
    await renameTo(ids.model, 'RrWriter')
    Schema.evict(schemaName)
    Model.evictForSchema(schemaName)

    const applied = await apply(1, 'RrAuthor')
    void applied
    expect((await Model.find({ modelFileId: ids.model }))!.modelName).toBe('RrWriter')
    const schema = (await Schema.find({ schemaName }))!
    await schema.waitForReady()
    expect(schema.models.map((model) => model.modelName)).toEqual(['RrWriter'])
    const saved = JSON.parse(await BaseFileManager.readFileAsString(await schema.saveNewVersion()))
    expect(Object.entries(saved.models)).toEqual([
      ['RrWriter', expect.objectContaining({ id: ids.model, previousNames: ['RrAuthor'] })],
    ])
  })

  it('a restart before the version is saved keeps a rename back to an earlier name', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RbAuthor')
    await apply(2, 'RbWriter', ['RbAuthor'])
    await renameTo(ids.model, 'RbAuthor')
    Schema.evict(schemaName)
    Model.evictForSchema(schemaName)

    await apply(2, 'RbWriter', ['RbAuthor'])
    expect(await rowName(ids.model)).toBe('RbAuthor')
    expect(await previousNames(ids.model)).toEqual(['RbWriter'])
  })

  it('records the schema a draft renamed before its publish was attested under', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RuAuthor')
    const item = await createDraft('RuAuthor', schemaName)
    await renameTo(ids.model, 'RuWriter')
    const seedUid = randomUid()
    const seedSchema = seedSchemaUid('bytes32 ru_writer')
    await recordPublishRequests([
      { seed: { seedLocalId: item.seedLocalId, seedUid, schemaUid: seedSchema, publisher: PUBLISHER, attestationCreatedAt: Date.now() } },
    ])
    expect((await types(item.seedLocalId)).seed).toEqual({ type: 'ru_writer', schemaUid: seedSchema })
  })

  it("a draft whose publish failed after the rename publishes under the new name", async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RqAuthor')
    const item = await createDraft('RqAuthor', schemaName)
    await db().update(seeds).set({ schemaUid: null }).where(eq(seeds.localId, item.seedLocalId))
    const attempt = generateId()
    await db().insert(publishAttempts).values({
      id: attempt, seedLocalId: item.seedLocalId, seedLocalIds: JSON.stringify([item.seedLocalId]),
      step: 'multiPublish', status: 'sending', requests: '[]', sender: '0x1', attester: '0x1', chainId: 1,
      createdAt: Date.now(), updatedAt: Date.now(),
    })
    await renameTo(ids.model, 'RqWriter')
    await db().delete(publishAttempts).where(eq(publishAttempts.id, attempt))
    const root = async () => (await getPublishGraph(item as any)).nodes.find((node) => node.kind === 'root')!
    expect((await root()).seedSchemaUid).toBeUndefined()
    // Once attested under it, that is the Seed's schema
    await publish(item.seedLocalId)
    expect((await root()).seedSchemaUid).toBe(seedSchemaUid('bytes32 rq_author'))
  })

  it('renames freely when the EAS name stays the same', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RuHTMLPage')
    const item = await createDraft('RuHTMLPage', schemaName)
    await publish(item.seedLocalId)
    const model = (await Model.find({ modelFileId: ids.model }))!
    model.modelName = 'RuHtmlPage'
    await vi.waitFor(async () => expect(await rowName(ids.model)).toBe('RuHtmlPage'))
    expect(await listed('RuHtmlPage', schemaName)).toEqual([item.seedLocalId])
  })

  it('a schema file rename moves every item, and loaded instances follow', async () => {
    const { ids, schemaName, model, applyModels } = newSchema()
    const refId = generateId()
    const book = (author: string) => ({
      id: `${ids.model}b`,
      properties: { author: { id: refId, type: 'Relation', model: author } },
    })
    await applyModels(1, { RfAuthor: model(), RfBook: book('RfAuthor') })
    const draft = await createDraft('RfAuthor', schemaName)
    const published = await createDraft('RfAuthor', schemaName)
    await publish(published.seedLocalId)
    const synced = await insertSynced('rf_author')
    const loaded = (await Model.find({ modelFileId: ids.model }))!
    const ref = (await ModelProperty.find({ propertyFileId: refId }))!

    const warnings = await collectWarnings(() =>
      applyModels(2, { RfWriter: model(['RfAuthor']), RfBook: book('RfWriter') }),
    )

    expect(warnings).toEqual([])
    expect(await rowName(ids.model)).toBe('RfWriter')
    expect(await previousNames(ids.model)).toEqual(['RfAuthor'])
    expect(await listed('RfWriter')).toEqual([draft.seedLocalId, published.seedLocalId, synced].sort())
    expect((await types(draft.seedLocalId)).seed.schemaUid).toBeNull()
    expect((await types(published.seedLocalId)).seed.schemaUid).toBe(AUTHOR_UID)
    expect(loaded.modelName).toBe('RfWriter')
    expect(loaded.isEdited).toBe(false)
    expect(Model.getByName('RfWriter', schemaName)?.id).toBe(ids.model)
    expect(Model.getByName('RfAuthor', schemaName)).toBeUndefined()
    expect(published.modelName).toBe('RfWriter')
    expect(ref.getService().getSnapshot().context).toMatchObject({ ref: 'RfWriter', refModelName: 'RfWriter' })
    const item = await createDraft('RfWriter', schemaName)
    expect((await types(item.seedLocalId)).seed.type).toBe('rf_writer')
  })

  it('a schema file that renames without previousNames is applied, with the line to add', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RgAuthor')
    const published = await createDraft('RgAuthor', schemaName)
    await publish(published.seedLocalId)

    const warnings = await collectWarnings(() => apply(2, 'RgWriter'))

    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('"previousNames": ["RgAuthor"]')
    expect(await previousNames(ids.model)).toEqual(['RgAuthor'])
    expect(await listed('RgWriter', schemaName)).toEqual([published.seedLocalId])
    // The next version the SDK writes declares it
    const schema = (await Schema.find({ schemaName }))!
    const property = (await ModelProperty.find({ propertyFileId: ids.name }))!
    property.name = 'fullName'
    await vi.waitFor(() => expect(schema.getService().getSnapshot().context._editedProperties?.size).toBeGreaterThan(0))
    const saved = JSON.parse(await BaseFileManager.readFileAsString(await schema.saveNewVersion()))
    expect(saved.models.RgWriter.previousNames).toEqual(['RgAuthor'])
  })

  it('two models swap names in one file', async () => {
    const { ids, schemaName, model, applyModels } = newSchema()
    const other = { id: `${ids.model}o`, properties: {} }
    await applyModels(1, { RhLeft: model(), RhRight: other })
    const left = await createDraft('RhLeft', schemaName)
    const right = (await Item.create({ modelName: 'RhRight', schemaName } as any)) as Item<any>
    await vi.waitFor(async () => expect((await types(right.seedLocalId)).seed?.type).toBe('rh_right'))

    await collectWarnings(() => applyModels(2, { RhRight: model(), RhLeft: other }))

    expect([await rowName(ids.model), await rowName(other.id)]).toEqual(['RhRight', 'RhLeft'])
    expect((await types(left.seedLocalId)).seed.type).toBe('rh_right')
    expect((await types(right.seedLocalId)).seed.type).toBe('rh_left')
    expect(Model.getByName('RhRight', schemaName)?.id).toBe(ids.model)
    expect(Model.getByName('RhLeft', schemaName)?.id).toBe(other.id)
  })

  it('a schema file that gives an earlier name to a new model is applied with a warning', async () => {
    const { ids, schemaName, model, apply, applyModels } = newSchema()
    await apply(1, 'RiAuthor')
    const old = await createDraft('RiAuthor', schemaName)
    await publish(old.seedLocalId)
    await apply(2, 'RiWriter', ['RiAuthor'])
    const newId = `${ids.model}n`

    const warnings = await collectWarnings(() =>
      applyModels(3, { RiWriter: model(), RiAuthor: { id: newId, properties: {} } }),
    )

    expect(warnings).toEqual([expect.stringMatching(/"RiAuthor" takes "RiAuthor", an earlier name of model "RiWriter"/)])
    expect(await rowName(newId)).toBe('RiAuthor')
    expect(await previousNames(ids.model)).toBeNull()
    expect(await listed('RiWriter', schemaName)).toEqual([old.seedLocalId])
  })

  it('refuses a file whose previousNames contradict its models', async () => {
    const { model, applyModels } = newSchema()
    const other = { id: generateId(), properties: {} }
    await expect(applyModels(1, { RjWriter: model(['RjAuthor']), RjAuthor: other })).rejects.toThrow(/RjAuthor/)
    await expect(
      applyModels(1, { RjWriter: model(['RjAuthor']), RjEditor: { ...other, previousNames: ['RjAuthor'] } }),
    ).rejects.toThrow(/earlier name of model/)
    await expect(applyModels(1, { RjWriter: model('RjAuthor') })).rejects.toThrow(/previousNames must be a list/)
  })

  it('a file that declares an earlier name later claims the items still under it', async () => {
    const { ids, apply } = newSchema()
    await apply(1, 'RkWriter')
    const synced = await insertSynced('rk_author')
    expect(await listed('RkWriter')).toEqual([])
    await apply(2, 'RkWriter', ['RkAuthor'])
    expect(await listed('RkWriter')).toEqual([synced])
    // Kept by the database when a later file leaves it out
    await apply(3, 'RkWriter')
    expect(await previousNames(ids.model)).toEqual(['RkAuthor'])
  })
})
