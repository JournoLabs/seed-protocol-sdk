import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { and, eq, sql } from 'drizzle-orm'
import { BaseDb } from '@/db/Db/BaseDb'
import { BaseFileManager } from '@/helpers/FileManager/BaseFileManager'
import { SEED_PROTOCOL_SCHEMA_NAME } from '@/helpers/constants'
import { schemas } from '@/seedSchema/SchemaSchema'
import { models as modelsTable, properties as propertiesTable } from '@/seedSchema/ModelSchema'
import { metadata, pendingWrites, seeds } from '@/seedSchema'
import { Item } from '@/Item/Item'
import { ItemProperty } from '@/ItemProperty/ItemProperty'
import { appendOutboxOp, startItemOutbox } from '@/outbox'
import { drainOutbox, outboxIdleForTests, pauseOutboxDrainForTests } from '@/outbox/outbox'
import { getPendingPropertyRows } from '@/outbox/pendingValues'
import { Schema } from '@/Schema/Schema'
import { Model } from '@/Model/Model'
import { ModelProperty } from '@/ModelProperty/ModelProperty'
import { importJsonSchema, syncSchemaFromSource } from '@/imports/json'
import { renameModelProperty, updateModelProperties, whenDeferredSchemaReloadsSettled } from '@/helpers/updateSchema'
import { writeModelToDb, writePropertyToDb } from '@/helpers/db'
import { applySchemaFile, deriveSchemaFileId, resolveSchemaRow } from '@/helpers/schemaApply'
import { getSchemaFilePath, listLatestSchemaFiles, loadAllSchemasFromDb, readSchemaFile } from '@/helpers/schema'
import { processSchemaFilesOnce } from '@/client/actors/processSchemaFiles'
import type { SchemaFileFormat, SchemaFileInput } from '@/types/import'
import { setupTestEnvironment, teardownTestEnvironment, SETUP_HOOK_TIMEOUT_MS } from '../test-utils/client-init'
import { cleanupTestSchemaData } from '../test-utils/cleanupTestDb'
import { WAIT_TIMEOUT_MS } from '../test-utils/timeouts'
import { waitForItemIdle, waitForModelPropertyIdle } from '../test-utils/waitForIdle'
import { waitForPropertyInstances } from '../test-utils/getPublishPayloadIntegrationHelpers'

/**
 * applySchemaFile, resolveSchemaRow and writeNextSchemaVersion (helpers/schemaApply.ts): the one
 * path between schema files and rows.
 */
const testDescribe = typeof window === 'undefined' ? describe : describe.skip

const schemaRow = async (where: { id?: string; name?: string }) => {
  const db = BaseDb.getAppDb()!
  return db
    .select()
    .from(schemas)
    .where(where.id ? eq(schemas.schemaFileId, where.id) : eq(schemas.name, where.name!))
}

const propertyRow = async (modelFileId: string, name: string) => {
  const db = BaseDb.getAppDb()!
  const [model] = await db.select().from(modelsTable).where(eq(modelsTable.schemaFileId, modelFileId))
  const [row] = await db
    .select()
    .from(propertiesTable)
    .where(and(eq(propertiesTable.modelId, model!.id), eq(propertiesTable.name, name)))
  return row
}

testDescribe('applySchemaFile', () => {
  beforeAll(async () => {
    await setupTestEnvironment({ testFileUrl: import.meta.url, timeout: SETUP_HOOK_TIMEOUT_MS })
  }, SETUP_HOOK_TIMEOUT_MS)

  afterEach(async () => {
    vi.restoreAllMocks()
    await cleanupTestSchemaData()
  })

  afterAll(async () => {
    await teardownTestEnvironment()
  })

  // Audit V4 / defect 1.4: the rename was undone at the next init, which matched files by name.
  it('keeps a schema rename through the next init', async () => {
    const schemaId = 'apply-rename-schema'
    const oldName = 'Apply Rename Original'
    const newName = 'Apply Rename Renamed'
    const now = new Date().toISOString()
    const file: SchemaFileFormat = {
      $schema: 'https://seedprotocol.io/schemas/data-model/v1',
      version: 1,
      id: schemaId,
      metadata: { name: oldName, createdAt: now, updatedAt: now },
      models: { RenameNote: { id: 'apply-rename-note', properties: { title: { id: 'apply-rename-title', type: 'Text' } } } },
      enums: {},
      migrations: [],
    }
    await importJsonSchema({ contents: JSON.stringify(file) }, 1)

    const schema = (await Schema.create(oldName)) as Schema
    schema.name = newName
    await vi.waitFor(async () => expect((await schemaRow({ id: schemaId }))[0]?.name).toBe(newName), {
      timeout: WAIT_TIMEOUT_MS,
    })
    await vi.waitFor(() => expect(schema.version).toBe(2), { timeout: WAIT_TIMEOUT_MS })
    expect(schema.lastSaveError).toBeUndefined()

    // The rename is the next version file, under the new name
    const latest = (await listLatestSchemaFiles()).find((info) => info.schemaFileId === schemaId)
    expect(latest).toMatchObject({ name: newName, version: 2 })

    await processSchemaFilesOnce({})
    const rows = await schemaRow({ id: schemaId })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ name: newName, version: 2, isDraft: false })
    const loaded = (await loadAllSchemasFromDb()).filter((entry) => entry.schema.id === schemaId)
    expect(loaded.map((entry) => entry.schema.metadata.name)).toEqual([newName])
  }, 60_000)

  it('skips an unchanged config.schema on the second init', async () => {
    // PermaPress's shape: no ids, no timestamps, `dataType` and `ref` keys, models as an array
    const configSchema = {
      metadata: { name: 'Apply Config Schema' },
      models: [
        {
          name: 'ConfigPost',
          properties: [
            { name: 'title', dataType: 'text' },
            { name: 'publication', dataType: 'Relation', ref: 'ConfigPublication' },
          ],
        },
        { name: 'ConfigPublication', properties: [{ name: 'name', dataType: 'text' }] },
      ],
    } as unknown as SchemaFileInput

    await processSchemaFilesOnce({ schema: configSchema })
    const [first] = await schemaRow({ name: 'Apply Config Schema' })
    expect(first.contentHash).toBeTruthy()

    const transaction = vi.spyOn(BaseDb, 'transaction')
    const models = await processSchemaFilesOnce({ schema: configSchema })
    expect(transaction).not.toHaveBeenCalled()
    expect(Object.keys(models)).toEqual(expect.arrayContaining(['ConfigPost', 'ConfigPublication']))
    const [second] = await schemaRow({ name: 'Apply Config Schema' })
    expect(second).toEqual(first)
  }, 60_000)

  // The format URL moved from seedprotocol.org to seedprotocol.io; stored files keep the old one.
  it('matches a stored file that has the old $schema URL', async () => {
    const now = new Date().toISOString()
    const file: SchemaFileFormat = {
      $schema: 'https://seedprotocol.org/schemas/data-model/v1',
      version: 1,
      id: 'apply-format-url-schema',
      metadata: { name: 'Apply Format URL', createdAt: now, updatedAt: now },
      models: { FormatNote: { id: 'apply-format-note', properties: { title: { id: 'apply-format-title', type: 'Text' } } } },
      enums: {},
      migrations: [],
    }
    await applySchemaFile(file)

    const result = await applySchemaFile({ ...file, $schema: 'https://seedprotocol.io/schemas/data-model/v1' })
    expect(result.skipped).toBe(true)
  }, 60_000)

  it('derives the ids @seedprotocol/rdf derives for a schema file without ids', () => {
    // rdf's withSchemaIds (packages/rdf/src/schemaIds.ts) checks the same vector.
    expect([deriveSchemaFileId('Blog'), deriveSchemaFileId('Blog', 'Post'), deriveSchemaFileId('Blog', 'Post', 'title')]).toEqual([
      '5945b0f13a',
      '313a8733b8',
      'd594dfebd3',
    ])
  })

  it('assigns missing ids once, from the names, and keeps them when the schema changes', async () => {
    const name = 'Apply Stable Ids'
    const base: SchemaFileInput = {
      metadata: { name },
      models: { StablePost: { properties: { title: { type: 'Text' } } } },
    }
    const first = await applySchemaFile(base, { onChangedContent: 'replace' })
    const ids = {
      schema: first.schemaFile.id,
      model: first.schemaFile.models.StablePost.id,
      title: first.schemaFile.models.StablePost.properties.title.id,
    }
    expect(ids).toEqual({
      schema: deriveSchemaFileId(name),
      model: deriveSchemaFileId(name, 'StablePost'),
      title: deriveSchemaFileId(name, 'StablePost', 'title'),
    })
    // Written into the stored file
    const stored = await readSchemaFile(first.filePath!)
    expect(stored?.models.StablePost.properties.title.id).toBe(ids.title)

    const second = await applySchemaFile(
      {
        ...base,
        version: 2,
        models: { StablePost: { properties: { title: { type: 'Text' }, body: { type: 'Text' } } } },
      },
      { onChangedContent: 'replace' },
    )
    expect(second.schemaFile.id).toBe(ids.schema)
    expect(second.schemaFile.models.StablePost.id).toBe(ids.model)
    expect(second.schemaFile.models.StablePost.properties.title.id).toBe(ids.title)
    expect((await propertyRow(ids.model!, 'title'))?.schemaFileId).toBe(ids.title)
    expect(await schemaRow({ name })).toHaveLength(1)
  }, 60_000)

  it("reads `dataType`, `ref` and storage columns and keeps the file's other fields", async () => {
    const now = new Date().toISOString()
    const file: SchemaFileFormat = {
      $schema: 'https://seedprotocol.io/schemas/data-model/v1',
      version: 1,
      id: 'apply-shapes',
      metadata: { name: 'Apply Shapes', createdAt: now, updatedAt: now },
      models: {
        ShapePost: {
          id: 'apply-shapes-post',
          properties: {
            publication: { id: 'apply-shapes-pub', dataType: 'Relation', ref: 'ShapePublication' },
            cover: { id: 'apply-shapes-cover', dataType: 'Relation', refValueType: 'Image', ref: 'Image' },
            tags: { id: 'apply-shapes-tags', dataType: 'List', refValueType: 'Relation', ref: 'ShapePublication' },
            body: { id: 'apply-shapes-body', dataType: 'Html', htmlEmbeddedDataUriPolicy: 'preserve' },
            notes: { id: 'apply-shapes-notes', dataType: 'Text', storageType: 'ItemStorage', localStorageDir: '/notes', filenameSuffix: '.md' },
          },
        },
        ShapePublication: { id: 'apply-shapes-publication', properties: { name: { id: 'apply-shapes-name', type: 'Text' } } },
      },
      enums: {},
      migrations: [],
    }
    await importJsonSchema({ contents: JSON.stringify(file) })
    const db = BaseDb.getAppDb()!
    const [publication] = await db.select().from(modelsTable).where(eq(modelsTable.schemaFileId, 'apply-shapes-publication'))

    const relation = await propertyRow('apply-shapes-post', 'publication')
    expect(relation).toMatchObject({ dataType: 'Relation', refModelId: publication.id })
    expect(await propertyRow('apply-shapes-post', 'cover')).toMatchObject({ dataType: 'Relation', refValueType: 'Image' })
    expect(await propertyRow('apply-shapes-post', 'tags')).toMatchObject({ dataType: 'List', refValueType: 'Relation', refModelId: publication.id })
    expect(await propertyRow('apply-shapes-post', 'notes')).toMatchObject({ storageType: 'ItemStorage', localStorageDir: '/notes', filenameSuffix: '.md' })

    // A patch keeps every property it doesn't touch as it was
    await updateModelProperties('Apply Shapes', [
      { modelName: 'ShapePost', propertyName: 'notes', updates: { required: true } },
    ])
    expect(await propertyRow('apply-shapes-post', 'publication')).toMatchObject({ dataType: 'Relation', refModelId: publication.id })
    expect(await propertyRow('apply-shapes-post', 'notes')).toMatchObject({ required: true, storageType: 'ItemStorage' })
    expect(await propertyRow('apply-shapes-post', 'cover')).toMatchObject({ refValueType: 'Image' })
    const latest = (await listLatestSchemaFiles()).find((info) => info.schemaFileId === 'apply-shapes')!
    const saved = await readSchemaFile(latest.filePath)
    expect(saved?.version).toBe(2)
    expect(saved?.models.ShapePost.properties.body.htmlEmbeddedDataUriPolicy).toBe('preserve')
  }, 60_000)

  // G13-4: saveNewVersion wrote only what row-built instances carry
  it('saveNewVersion keeps fields the instances do not carry', async () => {
    const schemaName = 'Apply Next Version Fields'
    const now = new Date().toISOString()
    const file: SchemaFileFormat = {
      $schema: 'https://seedprotocol.io/schemas/data-model/v1',
      version: 1,
      id: 'apply-next-fields',
      metadata: { name: schemaName, createdAt: now, updatedAt: now },
      models: {
        FieldsPost: {
          id: 'apply-next-fields-post',
          description: 'A post',
          indexes: ['title'],
          properties: {
            title: { id: 'apply-next-fields-title', type: 'Text', validation: { maxLength: 80 }, description: 'Headline' },
            body: { id: 'apply-next-fields-body', type: 'Html', htmlEmbeddedDataUriPolicy: 'preserve', private: true },
          },
        },
      },
      enums: { Mood: ['calm'] },
      migrations: [],
    }
    await importJsonSchema({ contents: JSON.stringify(file) })
    // Loaded cold, the instances are built from rows
    Schema.clearCache()
    const schema = (await Schema.create(schemaName)) as Schema
    await Model.create('FieldsNote', schema, { properties: { text: { dataType: 'Text' } } })

    const saved = await readSchemaFile(await schema.saveNewVersion())
    expect(saved?.version).toBe(2)
    expect(saved?.enums).toEqual({ Mood: ['calm'] })
    expect(saved?.models.FieldsPost).toMatchObject({ description: 'A post', indexes: ['title'] })
    expect(saved?.models.FieldsPost.properties.title).toMatchObject({
      id: 'apply-next-fields-title',
      validation: { maxLength: 80 },
      description: 'Headline',
    })
    expect(saved?.models.FieldsPost.properties.body.htmlEmbeddedDataUriPolicy).toBe('preserve')
    expect(saved?.models.FieldsPost.properties.body.private).toBe(true)
    expect(saved?.models.FieldsPost.properties.title.private).toBeUndefined()
    expect(Object.keys(saved?.models ?? {}).sort()).toEqual(['FieldsNote', 'FieldsPost'])

    // The flag is part of the property's definition, where publish will read it.
    const { getPropertyDefinitions } = await import('@/helpers/propertyDefinition')
    const [modelRow] = await BaseDb.getAppDb()!.select().from(modelsTable).where(eq(modelsTable.schemaFileId, 'apply-next-fields-post'))
    const definitions = await getPropertyDefinitions(modelRow!.id)
    expect(definitions.get("body")?.private).toBe(true)
    expect(definitions.get("title")?.private).toBeUndefined()
  }, 60_000)

  it('syncSchemaFromSource replaces a changed file of the same id and version', async () => {
    const source: SchemaFileInput = {
      id: 'apply-sync-replace',
      metadata: { name: 'Apply Sync Replace' },
      models: { SyncNote: { properties: { title: { type: 'Text' } } } },
    }
    await syncSchemaFromSource(source)
    await syncSchemaFromSource({ ...source, models: { SyncNote: { properties: { title: { type: 'Number' } } } } })
    const [row] = await schemaRow({ id: 'apply-sync-replace' })
    expect(row.version).toBe(1)
    expect((await propertyRow(deriveSchemaFileId('Apply Sync Replace', 'SyncNote'), 'title'))?.dataType).toBe('Number')
  }, 60_000)

  // PermaPress twin: the browser FileManager logged ENOENT for SEEDPROTOCOL_Seed_Protocol_v1.json
  it('resolves the internal schema from its row without reading a file', async () => {
    const [row] = await schemaRow({ name: SEED_PROTOCOL_SCHEMA_NAME })
    expect(row?.schemaFileId).toBeTruthy()
    const read = vi.spyOn(BaseFileManager, 'readFileAsString')
    const { schema, filePath } = await resolveSchemaRow(row!)
    expect(read).not.toHaveBeenCalled()
    expect(filePath).toBeUndefined()
    expect(schema.metadata.name).toBe(SEED_PROTOCOL_SCHEMA_NAME)
    expect(Object.keys(schema.models)).toEqual(expect.arrayContaining(['Seed', 'Version', 'Metadata']))
  }, 60_000)

  /** Version `version` of a one-model schema whose properties are `{ [name]: id }`. */
  const idFile = (key: string, version: number, props: Record<string, string>): SchemaFileFormat => {
    const now = new Date().toISOString()
    return {
      $schema: 'https://seedprotocol.io/schemas/data-model/v1',
      version,
      id: `${key}-schema`,
      metadata: { name: `Apply ${key}`, createdAt: now, updatedAt: now },
      models: {
        [`${key}Note`]: {
          id: `${key}-note`,
          properties: Object.fromEntries(Object.entries(props).map(([name, id]) => [name, { id: `${key}-${id}`, type: 'Text' }])),
        },
      },
      enums: {},
      migrations: [],
    }
  }

  /** The model's property rows as `{ [property id]: { id: row id, name } }`. */
  const rowsById = async (key: string) => {
    const db = BaseDb.getAppDb()!
    const [model] = await db.select().from(modelsTable).where(eq(modelsTable.schemaFileId, `${key}-note`))
    const rows = await db.select().from(propertiesTable).where(eq(propertiesTable.modelId, model!.id))
    return Object.fromEntries(
      rows.map((row: typeof propertiesTable.$inferSelect) => [row.schemaFileId!.slice(key.length + 1), { id: row.id, name: row.name }]),
    )
  }

  it('renames a property to the name of one the file drops, and keeps the dropped row', async () => {
    await applySchemaFile(idFile('Take', 1, { title: 'a', headline: 'b', body: 'c' }))
    const before = await rowsById('Take')

    const renamed = { headline: 'a', body: 'c', extra: 'd' }
    await applySchemaFile(idFile('Take', 2, renamed))
    const after = await rowsById('Take')
    const aside = `headline_dropped_${before.b.id}`
    expect(after).toEqual({
      a: { id: before.a.id, name: 'headline' },
      b: { id: before.b.id, name: aside },
      c: before.c,
      d: { id: expect.any(Number), name: 'extra' },
    })
    // Cached instances follow their rows, by name too
    expect(ModelProperty.getById('Take-a')?.name).toBe('headline')
    expect(ModelProperty.getById('Take-b')?.name).toBe(aside)

    // The next version leaves the row that was moved aside alone
    await applySchemaFile(idFile('Take', 3, { ...renamed, more: 'e' }))
    expect((await rowsById('Take')).b).toEqual(after.b)

    // A file that brings the property back renames its row back
    await applySchemaFile(idFile('Take', 4, { title: 'a', headline: 'b', body: 'c' }))
    expect(await rowsById('Take')).toMatchObject(before)
  }, 60_000)

  it('swaps and rotates property names', async () => {
    await applySchemaFile(idFile('Swap', 1, { one: 'a', two: 'b', three: 'c' }))
    const before = await rowsById('Swap')

    await applySchemaFile(idFile('Swap', 2, { two: 'a', one: 'b', three: 'c' }))
    expect(await rowsById('Swap')).toEqual({
      a: { id: before.a.id, name: 'two' },
      b: { id: before.b.id, name: 'one' },
      c: before.c,
    })
    expect(ModelProperty.getById('Swap-a')?.name).toBe('two')
    expect(ModelProperty.getById('Swap-b')?.name).toBe('one')
    expect(ModelProperty.create({ modelName: 'SwapNote', name: 'one', dataType: 'Text' } as any, { waitForReady: false }).id).toBe('Swap-b')

    await applySchemaFile(idFile('Swap', 3, { three: 'a', two: 'b', one: 'c' }))
    expect(await rowsById('Swap')).toEqual({
      a: { id: before.a.id, name: 'three' },
      b: { id: before.b.id, name: 'two' },
      c: { id: before.c.id, name: 'one' },
    })
  }, 60_000)

  it('gives a locally edited property its new name when another property takes the old one', async () => {
    await applySchemaFile(idFile('Edited', 1, { one: 'a', two: 'b' }))
    const before = await rowsById('Edited')
    const db = BaseDb.getAppDb()!
    await db
      .update(propertiesTable)
      .set({ isEdited: true, required: true })
      .where(eq(propertiesTable.schemaFileId, 'Edited-b'))

    await applySchemaFile(idFile('Edited', 2, { two: 'a', one: 'b' }))
    expect(await rowsById('Edited')).toEqual({
      a: { id: before.a.id, name: 'two' },
      b: { id: before.b.id, name: 'one' },
    })
    expect(await propertyRow('Edited-note', 'one')).toMatchObject({ isEdited: true, required: true })
  }, 60_000)

  describe('a new property that takes the name of one renamed by id', () => {
    it.each([
      ['listed first', { title: 'c', headline: 'a' }],
      ['listed last', { headline: 'a', title: 'c' }],
    ])('keeps the renamed row, with the new property %s', async (_order, renamed) => {
      await applySchemaFile(idFile('Reuse', 1, { title: 'a' }))
      const before = await rowsById('Reuse')

      await applySchemaFile(idFile('Reuse', 2, renamed))
      const after = await rowsById('Reuse')
      expect(after).toEqual({
        a: { id: before.a.id, name: 'headline' },
        c: { id: expect.any(Number), name: 'title' },
      })
      expect(after.c.id).not.toBe(before.a.id)
      expect(ModelProperty.getById('Reuse-a')?.name).toBe('headline')
    }, 60_000)

    it('renames a locally edited row and keeps its other fields', async () => {
      await applySchemaFile(idFile('ReuseEdited', 1, { title: 'a', headline: 'b' }))
      const before = await rowsById('ReuseEdited')
      await BaseDb.getAppDb()!
        .update(propertiesTable)
        .set({ isEdited: true, required: true })
        .where(eq(propertiesTable.schemaFileId, 'ReuseEdited-a'))

      // `headline`'s row is dropped by the file, so it gives the name up too
      await applySchemaFile(idFile('ReuseEdited', 2, { title: 'c', headline: 'a' }))
      expect(await rowsById('ReuseEdited')).toEqual({
        a: { id: before.a.id, name: 'headline' },
        b: { id: before.b.id, name: `headline_dropped_${before.b.id}` },
        c: { id: expect.any(Number), name: 'title' },
      })
      expect(await propertyRow('ReuseEdited-note', 'headline')).toMatchObject({ isEdited: true, required: true })
    }, 60_000)

    it('takes over the row by name when the file no longer has its id', async () => {
      await applySchemaFile(idFile('ReuseTaken', 1, { title: 'a' }))
      const before = await rowsById('ReuseTaken')
      await applySchemaFile(idFile('ReuseTaken', 2, { title: 'c' }))
      expect(await rowsById('ReuseTaken')).toEqual({ c: before.a })
    }, 60_000)
  })

  describe('with edits waiting in the outbox', () => {
    afterEach(async () => {
      pauseOutboxDrainForTests(true)
      await outboxIdleForTests()
      await BaseDb.getAppDb()!.delete(pendingWrites)
      pauseOutboxDrainForTests(false)
      await cleanupTestSchemaData({ items: true })
    })

    const createNote = async (key: string, values: Record<string, unknown> = {}) => {
      const note = (await Item.create({ modelName: `${key}Note`, schemaName: `Apply ${key}`, ...values } as never)) as Item<any>
      await waitForItemIdle(note)
      await waitForPropertyInstances(note)
      return note
    }
    /** Assigns values with the drainer paused, then drops the instances: a reload before the ops apply. */
    const editAndReload = async (note: Item<any>, values: Record<string, unknown>) => {
      const { seedLocalId } = note
      pauseOutboxDrainForTests(true)
      await outboxIdleForTests()
      for (const [name, value] of Object.entries(values)) {
        note.properties.find((p) => p.propertyName === name || p.propertyName === `${name}Id`)!.value = value
      }
      await vi.waitFor(async () => expect(await opNames(seedLocalId)).toHaveLength(Object.keys(values).length), {
        timeout: WAIT_TIMEOUT_MS,
      })
      Item.dropCachedInstancesForSeedIds([seedLocalId])
      ItemProperty.clearInstanceCacheForItem(seedLocalId)
      return seedLocalId
    }
    const opNames = async (seedLocalId: string) => {
      const ops = await BaseDb.getAppDb()!
        .select({ name: pendingWrites.propertyName })
        .from(pendingWrites)
        .where(and(eq(pendingWrites.seedLocalId, seedLocalId), eq(pendingWrites.status, 'pending')))
        .orderBy(pendingWrites.id)
      return ops.map((op: { name: string | null }) => op.name)
    }
    const overlay = async (seedLocalId: string) =>
      Object.fromEntries([...(await getPendingPropertyRows(seedLocalId))].map(([name, row]) => [name, row.propertyValue]))
    /** The item's stored values as `{ [property id]: value }`. */
    const storedValues = async (key: string, seedLocalId: string) => {
      const rows = await BaseDb.getAppDb()!
        .select({ id: propertiesTable.schemaFileId, value: metadata.propertyValue })
        .from(metadata)
        .leftJoin(propertiesTable, eq(metadata.propertyId, propertiesTable.id))
        .where(eq(metadata.seedLocalId, seedLocalId))
      return Object.fromEntries(
        rows
          .filter((row: { value: string | null }) => row.value != null)
          .map((row: { id: string | null; value: string | null }) => [row.id?.slice(key.length + 1), row.value]),
      )
    }

    it('applies an edit to its property after a rename', async () => {
      await applySchemaFile(idFile('EditRename', 1, { title: 'a', body: 'b' }))
      const seedLocalId = await editAndReload(await createNote('EditRename', { body: 'text' }), { title: 'edited' })

      await applySchemaFile(idFile('EditRename', 2, { headline: 'a', body: 'b' }))
      expect(await overlay(seedLocalId)).toEqual({ headline: 'edited' })
      await drainOutbox()
      expect(await storedValues('EditRename', seedLocalId)).toEqual({ a: 'edited', b: 'text' })
    }, 60_000)

    it('applies edits to their properties after a swap', async () => {
      await applySchemaFile(idFile('EditSwap', 1, { one: 'a', two: 'b', three: 'c' }))
      const seedLocalId = await editAndReload(await createNote('EditSwap', { three: 'c' }), { one: 'edit of a', two: 'edit of b' })

      await applySchemaFile(idFile('EditSwap', 2, { two: 'a', one: 'b', three: 'c' }))
      expect(await overlay(seedLocalId)).toEqual({ two: 'edit of a', one: 'edit of b' })
      await drainOutbox()
      expect(await storedValues('EditSwap', seedLocalId)).toEqual({ a: 'edit of a', b: 'edit of b', c: 'c' })
    }, 60_000)

    it('keeps an edit of a dropped property off the one that takes its name', async () => {
      await applySchemaFile(idFile('EditDrop', 1, { title: 'a', headline: 'b' }))
      const seedLocalId = await editAndReload(await createNote('EditDrop', { title: 'a' }), { headline: 'edit of b' })

      await applySchemaFile(idFile('EditDrop', 2, { headline: 'a' }))
      expect(await opNames(seedLocalId)).toEqual([(await rowsById('EditDrop')).b.name])
      await drainOutbox()
      expect(await storedValues('EditDrop', seedLocalId)).toEqual({ a: 'a', b: 'edit of b' })
    }, 60_000)

    it('deletes the values of the property a waiting delete names after a swap', async () => {
      await applySchemaFile(idFile('DeleteSwap', 1, { one: 'a', two: 'b' }))
      const note = await createNote('DeleteSwap', { one: 'value of a', two: 'value of b' })
      const seedLocalId = await editAndReload(note, {})
      startItemOutbox()
      await appendOutboxOp({
        seedLocalId,
        propertyName: 'one',
        kind: 'delete',
        value: { mode: 'property', propertyNames: ['one'] },
      })

      await applySchemaFile(idFile('DeleteSwap', 2, { two: 'a', one: 'b' }))
      await drainOutbox()
      expect(await storedValues('DeleteSwap', seedLocalId)).toEqual({ b: 'value of b' })
    }, 60_000)

    it('moves an edit stored under the name with an Id suffix', async () => {
      const htmlFile = (version: number, props: Record<string, string>) => {
        const file = idFile('EditHtml', version, props)
        for (const property of Object.values(file.models.EditHtmlNote.properties)) property.type = 'Html'
        return file
      }
      await applySchemaFile(htmlFile(1, { intro: 'a', body: 'b' }))
      const seedLocalId = await editAndReload(await createNote('EditHtml'), { intro: '<p>a</p>', body: '<p>b</p>' })
      expect(await opNames(seedLocalId)).toEqual(['introId', 'bodyId'])

      await applySchemaFile(htmlFile(2, { body: 'a', intro: 'b' }))
      expect(await opNames(seedLocalId)).toEqual(['bodyId', 'introId'])
    }, 60_000)

    it("leaves another schema's same-named model alone", async () => {
      const other = idFile('EditOther', 1, { title: 'a' })
      other.models = { EditScopeNote: other.models.EditOtherNote }
      await applySchemaFile(idFile('EditScope', 1, { title: 'a' }))
      await applySchemaFile(other)
      const db = BaseDb.getAppDb()!
      const seedIds = ['edit-scope-mine', 'edit-scope-other', 'edit-scope-unknown']
      pauseOutboxDrainForTests(true)
      await db.insert(seeds).values([
        { localId: seedIds[0], type: 'edit_scope_note', modelFileId: 'EditScope-note' },
        { localId: seedIds[1], type: 'edit_scope_note', modelFileId: 'EditOther-note' },
        // Which of the two models this one belongs to isn't recorded
        { localId: seedIds[2], type: 'edit_scope_note' },
      ])
      for (const seedLocalId of seedIds) {
        await appendOutboxOp({ seedLocalId, propertyName: 'title', kind: 'set', value: { newValue: 'x' } })
      }

      await applySchemaFile(idFile('EditScope', 2, { headline: 'a' }))
      expect(await Promise.all(seedIds.map(opNames))).toEqual([['headline'], ['title'], ['title']])
      await db.delete(seeds).where(eq(seeds.localId, seedIds[2]))
    }, 60_000)

    it('moves the edits of an item that has no recorded model, by its type', async () => {
      await applySchemaFile(idFile('EditLegacy', 1, { title: 'a' }))
      const db = BaseDb.getAppDb()!
      pauseOutboxDrainForTests(true)
      await db.insert(seeds).values({ localId: 'edit-legacy', type: 'edit_legacy_note' })
      await appendOutboxOp({ seedLocalId: 'edit-legacy', propertyName: 'title', kind: 'set', value: { newValue: 'x' } })

      await applySchemaFile(idFile('EditLegacy', 2, { headline: 'a' }))
      expect(await opNames('edit-legacy')).toEqual(['headline'])
      await db.delete(seeds).where(eq(seeds.localId, 'edit-legacy'))
    }, 60_000)

    it('leaves the edits as they were when the apply fails', async () => {
      await applySchemaFile(idFile('EditRollback', 1, { title: 'a' }))
      const seedLocalId = await editAndReload(await createNote('EditRollback'), { title: 'edited' })
      const db = BaseDb.getAppDb()!
      await db.run(sql`
        CREATE TRIGGER refuse_other_model BEFORE INSERT ON models WHEN NEW.name = 'EditRollbackOther'
        BEGIN SELECT RAISE(ABORT, 'model refused'); END`)
      try {
        const file = idFile('EditRollback', 2, { headline: 'a' })
        file.models.EditRollbackOther = { id: 'EditRollback-other', properties: { x: { id: 'EditRollback-x', type: 'Text' } } }
        await expect(applySchemaFile(file)).rejects.toThrow(/EditRollbackOther/)
      } finally {
        await db.run(sql`DROP TRIGGER refuse_other_model`)
      }
      expect(await opNames(seedLocalId)).toEqual(['title'])
    }, 60_000)

    it('follows renameModelProperty calls that swap two names before the first one is applied', async () => {
      await applySchemaFile(idFile('EditCalls', 1, { one: 'a', two: 'b' }))
      const seedLocalId = await editAndReload(await createNote('EditCalls'), { one: 'edit of a', two: 'edit of b' })

      await renameModelProperty('Apply EditCalls', 'EditCallsNote', 'one', 'spare')
      await renameModelProperty('Apply EditCalls', 'EditCallsNote', 'two', 'one')
      await renameModelProperty('Apply EditCalls', 'EditCallsNote', 'spare', 'two')
      await whenDeferredSchemaReloadsSettled()
      const names = await rowsById('EditCalls')
      expect(await overlay(seedLocalId)).toEqual({ [names.a.name]: 'edit of a', [names.b.name]: 'edit of b' })
      expect([names.a.name, names.b.name]).toEqual(['two', 'one'])
    }, 60_000)

    describe('and a rename through the ModelProperty name setter', () => {
      const setName = async (key: string, id: string, name: string) => {
        const property = (await ModelProperty.createById(`${key}-${id}`))!
        property.name = name
        await vi.waitFor(async () => expect((await rowsById(key))[id].name).toBe(name), { timeout: WAIT_TIMEOUT_MS })
        await waitForModelPropertyIdle(property)
      }
      const saveNewVersion = async (key: string) => {
        const schema = (await Schema.create(`Apply ${key}`)) as Schema
        await schema.saveNewVersion()
      }

      it('applies an edit to its property', async () => {
        await applySchemaFile(idFile('SetterRename', 1, { title: 'a', body: 'b' }))
        const seedLocalId = await editAndReload(await createNote('SetterRename', { body: 'text' }), { title: 'edited' })

        await setName('SetterRename', 'a', 'headline')
        expect(await overlay(seedLocalId)).toEqual({ headline: 'edited' })
        await drainOutbox()
        expect(await storedValues('SetterRename', seedLocalId)).toEqual({ a: 'edited', b: 'text' })
      }, 60_000)

      it('keeps an edit under the new name through saveNewVersion', async () => {
        await applySchemaFile(idFile('SetterVersion', 1, { title: 'a', body: 'b' }))
        const seedLocalId = await editAndReload(await createNote('SetterVersion', { body: 'text' }), { title: 'edited' })

        await setName('SetterVersion', 'a', 'headline')
        await saveNewVersion('SetterVersion')
        expect((await rowsById('SetterVersion')).a.name).toBe('headline')
        expect(await overlay(seedLocalId)).toEqual({ headline: 'edited' })
        await drainOutbox()
        expect(await storedValues('SetterVersion', seedLocalId)).toEqual({ a: 'edited', b: 'text' })
      }, 60_000)

      it('moves an edit made under the old name before the rename is saved', async () => {
        await applySchemaFile(idFile('SetterBetween', 1, { title: 'a' }))
        const seedLocalId = await editAndReload(await createNote('SetterBetween'), {})

        const renamed = setName('SetterBetween', 'a', 'headline')
        await appendOutboxOp({ seedLocalId, propertyName: 'title', kind: 'set', value: { newValue: 'edited' } })
        await renamed
        expect(await overlay(seedLocalId)).toEqual({ headline: 'edited' })
        await drainOutbox()
        expect(await storedValues('SetterBetween', seedLocalId)).toEqual({ a: 'edited' })
      }, 60_000)

      it('deletes the values of the property a waiting delete names', async () => {
        await applySchemaFile(idFile('SetterDelete', 1, { one: 'a', two: 'b' }))
        const note = await createNote('SetterDelete', { one: 'value of a', two: 'value of b' })
        const seedLocalId = await editAndReload(note, {})
        startItemOutbox()
        await appendOutboxOp({
          seedLocalId,
          propertyName: 'one',
          kind: 'delete',
          value: { mode: 'property', propertyNames: ['one'] },
        })

        await setName('SetterDelete', 'a', 'spare')
        await setName('SetterDelete', 'b', 'one')
        await drainOutbox()
        expect(await storedValues('SetterDelete', seedLocalId)).toEqual({ b: 'value of b' })
      }, 60_000)

      it.each([
        ['SetterSwap', false],
        ['SetterSwapVersion', true],
      ])('applies edits to their properties after a swap through a spare name (%s, new version: %s)', async (key, newVersion) => {
        await applySchemaFile(idFile(key, 1, { one: 'a', two: 'b' }))
        const seedLocalId = await editAndReload(await createNote(key), { one: 'edit of a', two: 'edit of b' })

        await setName(key, 'a', 'spare')
        await setName(key, 'b', 'one')
        await setName(key, 'a', 'two')
        if (newVersion) await saveNewVersion(key)
        expect(await opNames(seedLocalId)).toEqual(['two', 'one'])
        expect(await overlay(seedLocalId)).toEqual({ two: 'edit of a', one: 'edit of b' })
        await drainOutbox()
        expect(await storedValues(key, seedLocalId)).toEqual({ a: 'edit of a', b: 'edit of b' })
      }, 60_000)
    })

    it.each(['writePropertyToDb', 'writeModelToDb'] as const)('moves an edit when %s renames the row', async (writer) => {
      const key = `Edit${writer}`
      await applySchemaFile(idFile(key, 1, { title: 'a' }))
      const seedLocalId = await editAndReload(await createNote(key), { title: 'edited' })
      const [model] = await BaseDb.getAppDb()!.select().from(modelsTable).where(eq(modelsTable.schemaFileId, `${key}-note`))
      const [schema] = await schemaRow({ id: `${key}-schema` })

      if (writer === 'writePropertyToDb') {
        await writePropertyToDb(`${key}-a`, { modelId: model!.id, name: 'headline', dataType: 'Text' })
      } else {
        const properties = { headline: { id: `${key}-a`, dataType: 'Text' } }
        await writeModelToDb(`${key}-note`, { modelName: `${key}Note`, schemaId: schema!.id, properties })
      }
      expect((await rowsById(key)).a.name).toBe('headline')
      expect(await overlay(seedLocalId)).toEqual({ headline: 'edited' })
    }, 60_000)
  })

  describe('with a model that cannot be written', () => {
    const refuse = () =>
      BaseDb.getAppDb()!.run(sql`
        CREATE TRIGGER refuse_property BEFORE INSERT ON properties WHEN NEW.name = 'refused'
        BEGIN SELECT RAISE(ABORT, 'property refused'); END`)
    const allow = () => BaseDb.getAppDb()!.run(sql`DROP TRIGGER IF EXISTS refuse_property`)
    afterEach(async () => {
      await allow()
    })

    it('writes nothing, names every failed model, and applies the same file again', async () => {
      const file = idFile('Refuse', 1, { title: 'a', refused: 'b' })
      file.models.RefuseOther = { id: 'Refuse-other', properties: { refused: { id: 'Refuse-o', type: 'Text' } } }
      file.models.RefuseFine = { id: 'Refuse-fine', properties: { title: { id: 'Refuse-f', type: 'Text' } } }
      await refuse()
      await expect(applySchemaFile(file)).rejects.toThrow(/RefuseNote.*RefuseOther/)
      expect(await schemaRow({ id: 'Refuse-schema' })).toEqual([])
      const db = BaseDb.getAppDb()!
      expect(await db.select().from(modelsTable).where(eq(modelsTable.schemaFileId, 'Refuse-fine'))).toEqual([])

      await allow()
      const second = await applySchemaFile(file)
      expect(second.skipped).toBe(false)
      expect(second.schemaRecord.contentHash).toBeTruthy()
      expect(Object.values(await rowsById('Refuse')).map((row) => row.name)).toEqual(['title', 'refused'])
      expect((await applySchemaFile(file)).skipped).toBe(true)
    }, 60_000)

    it('reports a pending file once at init and loads the other schemas', async () => {
      await refuse()
      for (const file of [idFile('Bad', 1, { refused: 'a' }), idFile('Good', 1, { title: 'a' })]) {
        await BaseFileManager.saveFile(getSchemaFilePath(file.id!, file.metadata.name, file.version), JSON.stringify(file))
      }
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const models = await processSchemaFilesOnce({})
      expect(Object.keys(models)).toContain('GoodNote')
      expect(Object.keys(models)).not.toContain('BadNote')
      expect(warn.mock.calls.filter((args) => args.join(' ').includes('BadNote'))).toHaveLength(1)
      expect(await schemaRow({ id: 'Bad-schema' })).toEqual([])
    }, 60_000)

    it('fails init for config.schema, naming the model', async () => {
      await refuse()
      await expect(processSchemaFilesOnce({ schema: idFile('Config', 1, { refused: 'a' }) as unknown as SchemaFileInput })).rejects.toThrow(
        /config\.schema.*ConfigNote/,
      )
    }, 60_000)
  })
})
