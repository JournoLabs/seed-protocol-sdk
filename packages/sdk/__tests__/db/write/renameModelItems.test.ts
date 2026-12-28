/** Renaming a model: its drafts follow, and published items stop an API rename. */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import { BaseDb } from '@/db/Db/BaseDb'
import { metadata, models, modelUids, pendingWrites, publishAttempts, schemas, seeds, versions } from '@/seedSchema'
import { Model } from '@/Model/Model'
import { ModelRenameError } from '@/Model/errors'
import { ModelProperty } from '@/ModelProperty/ModelProperty'
import { Schema } from '@/Schema/Schema'
import { BaseFileManager } from '@/helpers/FileManager/BaseFileManager'
import { writeModelToDb } from '@/helpers/db'
import { queueDraftSave } from '@/helpers/entity/draftSaveErrors'
import { Item } from '@/Item/Item'
import { importJsonSchema } from '@/imports/json'
import { generateId } from '@/helpers'
import { setupTestEnvironment, teardownTestEnvironment, SETUP_HOOK_TIMEOUT_MS } from '../../test-utils/client-init'

const AUTHOR_UID = '0x' + 'a'.repeat(64)
const randomUid = () =>
  '0x' + Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join('')
const db = () => BaseDb.getAppDb()!

const newSchema = () => {
  const key = generateId()
  const ids = { schema: `s${key}`, model: `m${key}`, name: `p${key}` }
  const schemaName = `Rename ${key}`
  const apply = (version: number, modelName: string) =>
    importJsonSchema(
      {
        contents: JSON.stringify({
          $schema: 'https://seedprotocol.io/schemas/data-model/v1',
          version,
          id: ids.schema,
          metadata: { name: schemaName, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
          models: { [modelName]: { id: ids.model, properties: { name: { id: ids.name, type: 'Text' } } } },
          enums: {},
          migrations: [],
        }),
      },
      version,
    )
  return { ids, schemaName, apply }
}

const createDraft = async (modelName: string, schemaName: string) => {
  const item = await Item.create({ modelName, schemaName, name: 'Ada' } as any)
  await vi.waitFor(async () => expect(await db().select().from(versions).where(eq(versions.seedLocalId, item.seedLocalId))).toHaveLength(1))
  await db().update(seeds).set({ schemaUid: AUTHOR_UID }).where(eq(seeds.localId, item.seedLocalId))
  return item
}
const publish = async (seedLocalId: string) => db().update(seeds).set({ uid: randomUid() }).where(eq(seeds.localId, seedLocalId))
const listed = async (modelName: string, schemaName: string) =>
  (await Item.all(modelName, undefined, { schemaName, includeEas: true } as any)).map((item) => item.seedLocalId).sort()
const rowName = async (modelFileId: string) =>
  (await db().select({ name: models.name }).from(models).where(eq(models.schemaFileId, modelFileId)))[0]?.name
const schemaRowId = async (id: string) =>
  (await db().select({ id: schemas.id }).from(schemas).where(eq(schemas.schemaFileId, id)))[0].id as number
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

  it('refuses the rename when an item is published, and the model keeps its name', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RpAuthor')
    const draft = await createDraft('RpAuthor', schemaName)
    const published = await createDraft('RpAuthor', schemaName)
    await publish(published.seedLocalId)
    const model = (await Model.find({ modelFileId: ids.model }))!

    model.modelName = 'RpWriter'
    await vi.waitFor(() => expect(model.lastSaveError).toBeInstanceOf(ModelRenameError))

    expect(model.lastSaveError).toMatchObject({ modelName: 'RpAuthor', newName: 'RpWriter', publishedItems: 1 })
    expect(await rowName(ids.model)).toBe('RpAuthor')
    expect(model.modelName).toBe('RpAuthor')
    expect(Model.getByName('RpAuthor', schemaName)?.id).toBe(ids.model)
    expect(Model.getByName('RpWriter', schemaName)).toBeUndefined()
    expect(await listed('RpAuthor', schemaName)).toEqual([draft.seedLocalId, published.seedLocalId].sort())
  })

  it('counts a synced item, which has no model id, and one being published', async () => {
    const synced = newSchema()
    await synced.apply(1, 'RsAuthor')
    await db().insert(seeds).values({ localId: generateId(), uid: randomUid(), type: 'rs_author' })
    const syncedModel = (await Model.find({ modelFileId: synced.ids.model }))!
    syncedModel.modelName = 'RsWriter'
    await vi.waitFor(() => expect(syncedModel.lastSaveError).toBeInstanceOf(ModelRenameError))

    const sending = newSchema()
    await sending.apply(1, 'RtAuthor')
    const item = await createDraft('RtAuthor', sending.schemaName)
    await db().insert(publishAttempts).values({
      id: generateId(), seedLocalId: item.seedLocalId, seedLocalIds: JSON.stringify([item.seedLocalId]),
      step: 'multiPublish', status: 'sending', requests: '[]', sender: '0x1', attester: '0x1', chainId: 1,
      createdAt: Date.now(), updatedAt: Date.now(),
    })
    const sendingModel = (await Model.find({ modelFileId: sending.ids.model }))!
    sendingModel.modelName = 'RtWriter'
    await vi.waitFor(() => expect(sendingModel.lastSaveError).toBeInstanceOf(ModelRenameError))
    expect((await types(item.seedLocalId)).seed.type).toBe('rt_author')
  })

  it('ends on the stored name after two quick refused renames', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RvAuthor')
    await publish((await createDraft('RvAuthor', schemaName)).seedLocalId)
    const model = (await Model.find({ modelFileId: ids.model }))!
    model.modelName = 'RvWriter'
    model.modelName = 'RvEditor'
    await vi.waitFor(() => expect(model.lastSaveError).toMatchObject({ modelName: 'RvAuthor', newName: 'RvEditor' }))
    expect(model.modelName).toBe('RvAuthor')
    expect(await rowName(ids.model)).toBe('RvAuthor')
  })

  it('saveNewVersion after a refused rename writes the old name', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RwAuthor')
    await publish((await createDraft('RwAuthor', schemaName)).seedLocalId)
    const schema = (await Schema.find({ schemaName }))!
    const model = (await Model.find({ modelFileId: ids.model }))!
    const property = (await ModelProperty.find({ propertyFileId: ids.name }))!
    property.name = 'fullName'
    await vi.waitFor(() => expect(schema.getService().getSnapshot().context._editedProperties?.size).toBeGreaterThan(0))

    // The rename is still waiting for an earlier save of the model when the version is saved
    void queueDraftSave(ids.model, () => new Promise((resolve) => setTimeout(resolve, 500)))
    model.modelName = 'RwWriter'
    const filePath = await schema.saveNewVersion()

    expect(Object.keys(JSON.parse(await BaseFileManager.readFileAsString(filePath)).models)).toEqual(['RwAuthor'])
    expect(await rowName(ids.model)).toBe('RwAuthor')
  })

  it('refuses a model write with the id of a model that has published items and another name', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RxAuthor')
    await publish((await createDraft('RxAuthor', schemaName)).seedLocalId)
    await expect(
      writeModelToDb(ids.model, { modelName: 'RxWriter', schemaId: await schemaRowId(ids.schema) }),
    ).rejects.toBeInstanceOf(ModelRenameError)
    expect(await rowName(ids.model)).toBe('RxAuthor')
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

  it('a schema file rename moves drafts, and warns about published items it leaves behind', async () => {
    const { ids, schemaName, apply } = newSchema()
    await apply(1, 'RfAuthor')
    const draft = await createDraft('RfAuthor', schemaName)
    const published = await createDraft('RfAuthor', schemaName)
    await publish(published.seedLocalId)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await apply(2, 'RfWriter')
      const messages = warn.mock.calls.map((call) => call.join(' '))
      expect(messages.filter((m) => m.includes('"RfAuthor"') && m.includes('"RfWriter"') && m.includes('1 published'))).toHaveLength(1)
    } finally {
      warn.mockRestore()
    }
    expect(await rowName(ids.model)).toBe('RfWriter')
    expect(await listed('RfWriter', schemaName)).toEqual([draft.seedLocalId])
    const rows = await db().select({ type: seeds.type }).from(seeds).where(inArray(seeds.localId, [published.seedLocalId]))
    expect(rows).toEqual([{ type: 'rf_author' }])
  })
})
