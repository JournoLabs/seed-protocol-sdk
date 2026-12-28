import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { BaseDb } from '@/db/Db/BaseDb'
import { getPublishGraph } from '@/db/read/publishGraph'
import { getPublishModels } from '@/db/read/publishModels'
import { models as modelsTable, properties as propertiesTable } from '@/seedSchema/ModelSchema'
import { Item } from '@/Item/Item'
import { ItemProperty } from '@/ItemProperty/ItemProperty'
import { Model } from '@/Model/Model'
import { applySchemaFile, deriveSchemaFileId } from '@/helpers/schemaApply'
import { processSchemaFilesOnce } from '@/client/actors/processSchemaFiles'
import { appendOutboxOp } from '@/outbox'
import { drainOutbox, outboxIdleForTests, pauseOutboxDrainForTests } from '@/outbox/outbox'
import { BaseFileManager } from '@/helpers/FileManager/BaseFileManager'
import { writeModelToDb, writePropertyToDb } from '@/helpers/db'
import { ModelProperty } from '@/ModelProperty/ModelProperty'
import { Schema } from '@/Schema/Schema'
import { readSchemaFile } from '@/helpers/schema'
import type { SchemaFileFormat } from '@/types/import'
import { setupTestEnvironment, teardownTestEnvironment, SETUP_HOOK_TIMEOUT_MS } from '../test-utils/client-init'
import { cleanupTestSchemaData } from '../test-utils/cleanupTestDb'
import { WAIT_TIMEOUT_MS } from '../test-utils/timeouts'
import { waitForItemIdle, waitForModelPropertyIdle, waitForPropertyInstances } from '../test-utils/waitForIdle'

/** Properties a schema file no longer has (`properties.is_dropped`), and ids of properties without one. */
const testDescribe = typeof window === 'undefined' ? describe : describe.skip

/** Version `version` of a one-model schema whose Text properties are `{ [name]: id }`; no id for `null`. */
const idFile = (key: string, version: number, props: Record<string, string | null>): SchemaFileFormat => {
  const now = new Date().toISOString()
  return {
    $schema: 'https://seedprotocol.io/schemas/data-model/v1',
    version,
    id: `${key}-schema`,
    metadata: { name: `Dropped ${key}`, createdAt: now, updatedAt: now },
    models: {
      [`${key}Note`]: {
        id: `${key}-note`,
        properties: Object.fromEntries(
          Object.entries(props).map(([name, id]) => [name, { ...(id && { id: `${key}-${id}` }), type: 'Text' }]),
        ),
      },
    },
    enums: {},
    migrations: [],
  } as SchemaFileFormat
}

const rowsOf = async (key: string): Promise<(typeof propertiesTable.$inferSelect)[]> => {
  const db = BaseDb.getAppDb()!
  const [model] = await db.select().from(modelsTable).where(eq(modelsTable.schemaFileId, `${key}-note`))
  return db.select().from(propertiesTable).where(eq(propertiesTable.modelId, model!.id))
}
const rowOf = async (key: string, id: string) => (await rowsOf(key)).find((row) => row.schemaFileId === `${key}-${id}`)!

const modelNames = (key: string) =>
  Model.getById(`${key}-note`)!.properties.map((property: { name: string }) => property.name).sort()

const createNote = async (key: string, values: Record<string, unknown>) => {
  const note = (await Item.create({ modelName: `${key}Note`, schemaName: `Dropped ${key}`, ...values } as never)) as Item<any>
  await waitForItemIdle(note)
  await waitForPropertyInstances(note)
  return note
}
const reload = async (key: string, seedLocalId: string) => {
  Item.dropCachedInstancesForSeedIds([seedLocalId])
  ItemProperty.clearInstanceCacheForItem(seedLocalId)
  const note = (await Item.find({ modelName: `${key}Note`, seedLocalId } as never)) as Item<any>
  await waitForItemIdle(note)
  await waitForPropertyInstances(note)
  return note
}
const itemValues = (note: Item<any>) =>
  Object.fromEntries(note.properties.filter((p) => p.value != null).map((p) => [p.propertyName, p.value]))
const publishKeys = async (seedLocalId: string) =>
  (await getPublishGraph({ seedLocalId })).root.properties.map((property) => property.key).sort()

testDescribe('properties a schema file drops', () => {
  beforeAll(async () => {
    await setupTestEnvironment({ testFileUrl: import.meta.url, timeout: SETUP_HOOK_TIMEOUT_MS })
  }, SETUP_HOOK_TIMEOUT_MS)

  afterEach(async () => {
    vi.restoreAllMocks()
    await cleanupTestSchemaData({ items: true })
  })

  afterAll(async () => {
    await teardownTestEnvironment()
  })

  it.each([
    ['another property takes its name', 'Clash', { title: 'b' }, { title: 'value of b' }],
    ['its name stays free', 'Free', { other: 'b' }, { other: 'value of b' }],
  ] as const)('are not listed or published when %s', async (_case, key, v2, values) => {
    await applySchemaFile(idFile(key, 1, { title: 'a', other: 'b' }))
    const { seedLocalId } = await createNote(key, { title: 'value of a', other: 'value of b' })

    await applySchemaFile(idFile(key, 2, v2))
    const live = Object.keys(v2)
    expect(modelNames(key)).toEqual(live)
    expect(itemValues(await reload(key, seedLocalId))).toEqual(values)
    expect(await publishKeys(seedLocalId)).toEqual(live)
    const [model] = await getPublishModels([`${key}Note`], { schemaName: `Dropped ${key}` })
    expect(model.properties.map((property) => property.key)).toEqual(live)
  }, 60_000)

  it('are dropped by a file changed in place at the same version too', async () => {
    const config = (props: Record<string, string>) => processSchemaFilesOnce({ schema: idFile('Place', 1, props) as never })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await config({ title: 'a', other: 'b' })
    await config({ other: 'b' })
    expect(modelNames('Place')).toEqual(['other'])
    // Put back, then dropped by a later version: what the heads-up for 0.8.6 rows recommends
    await config({ title: 'a', other: 'b' })
    expect(modelNames('Place')).toEqual(['other', 'title'])
    await applySchemaFile(idFile('Place', 2, { other: 'b' }))
    expect(modelNames('Place')).toEqual(['other'])
  }, 60_000)

  it('gives a new property without an id its own when a renamed one had its name', async () => {
    await applySchemaFile(idFile('NoId', 1, { a: 'A', b: 'B' }))
    const before = await rowOf('NoId', 'B')
    const { seedLocalId } = await createNote('NoId', { b: 'value of b' })

    await applySchemaFile(idFile('NoId', 2, { c: 'B', b: null }))
    const rows = await rowsOf('NoId')
    expect(await rowOf('NoId', 'B')).toMatchObject({ id: before.id, name: 'c' })
    const added = rows.find((row) => row.name === 'b')
    expect(added?.schemaFileId).toBeTruthy()
    expect(added?.id).not.toBe(before.id)
    expect(itemValues(await reload('NoId', seedLocalId))).toEqual({ c: 'value of b' })
  }, 60_000)

  // rdf's withSchemaIds checks the same vector (packages/rdf/__tests__/schemaIds.test.ts).
  it.each([
    ['first', ['title', 'headline']],
    ['last', ['headline', 'title']],
  ])('derives another id when the one from its name is taken, listed %s', async (_order, names) => {
    const file = idFile('Blog', 1, {})
    file.metadata.name = 'Blog'
    const props: Record<string, any> = { title: { type: 'Text' }, headline: { id: 'd594dfebd3', type: 'Text' } }
    file.models = { Post: { properties: Object.fromEntries(names.map((name) => [name, props[name]])) } } as never
    const { schemaFile } = await applySchemaFile(file)
    expect(schemaFile.models.Post.properties.title.id).toBe(deriveSchemaFileId('Blog', 'Post', 'title', '2'))
    expect(schemaFile.models.Post.properties.title.id).toBe('f6dbf495e8')
  }, 60_000)

  it('repairs a stored file in which 0.8.6 gave a renamed and a new property one id', async () => {
    const v2 = () => idFile('Shares', 2, { c: 'B', b: null })
    await applySchemaFile(idFile('Shares', 1, { b: 'B' }))
    const { id } = await rowOf('Shares', 'B')
    // As 0.8.6 left it: both have the id in the file, and the row kept its old name
    const { filePath } = await applySchemaFile(idFile('Shares', 2, { b: 'B' }))
    await BaseFileManager.saveFile(filePath!, JSON.stringify(idFile('Shares', 2, { c: 'B', b: 'B' })))

    await applySchemaFile(v2())
    expect(await rowOf('Shares', 'B')).toMatchObject({ id, name: 'c' })
    expect(modelNames('Shares')).toEqual(['b', 'c'])
    expect((await applySchemaFile(v2())).skipped).toBe(true)
  }, 60_000)

  it('applies a file once when an edited row keeps the id it had', async () => {
    await applySchemaFile(idFile('EditedId', 1, { title: 'a' }))
    await BaseDb.getAppDb()!
      .update(propertiesTable)
      .set({ isEdited: true })
      .where(eq(propertiesTable.schemaFileId, 'EditedId-a'))
    await applySchemaFile(idFile('EditedId', 2, { title: 'b' }))
    expect((await applySchemaFile(idFile('EditedId', 2, { title: 'b' }))).skipped).toBe(true)
    expect((await rowOf('EditedId', 'a')).isDropped).toBe(false)
  }, 60_000)

  it('are no longer listed by an item that is already loaded', async () => {
    await applySchemaFile(idFile('Loaded', 1, { title: 'a', other: 'b' }))
    const note = await createNote('Loaded', { title: 'value of a', other: 'value of b' })
    expect(itemValues(note)).toEqual({ title: 'value of a', other: 'value of b' })
    await applySchemaFile(idFile('Loaded', 2, { other: 'b' }))
    await vi.waitFor(() => expect(itemValues(note)).toEqual({ other: 'value of b' }))
  }, 60_000)

  describe('rows 0.8.6 left unmarked', () => {
    /** What 0.8.6 left after applying a file that drops `a`: the row as it is now, without the flag. */
    const unmark = (key: string) =>
      BaseDb.getAppDb()!
        .update(propertiesTable)
        .set({ isDropped: false })
        .where(eq(propertiesTable.schemaFileId, `${key}-a`))

    it.each([
      ['OldClash', { title: 'b' }],
      ['OldFree', { other: 'b' }],
    ])('are marked at the next init (%s)', async (key, v2) => {
      await applySchemaFile(idFile(key, 1, { title: 'a', other: 'b' }))
      await applySchemaFile(idFile(key, 2, v2))
      const { name } = await rowOf(key, 'a')
      await unmark(key)

      await processSchemaFilesOnce({})
      expect(await rowOf(key, 'a')).toMatchObject({ name, isDropped: true })
      expect(modelNames(key)).toEqual(Object.keys(v2))
    }, 60_000)

    it('are marked when the app passes the same file again, once', async () => {
      const v2 = idFile('OldSame', 2, { other: 'b' })
      await applySchemaFile(idFile('OldSame', 1, { title: 'a', other: 'b' }))
      await applySchemaFile(structuredClone(v2))
      await unmark('OldSame')

      expect((await applySchemaFile(structuredClone(v2))).skipped).toBe(false)
      expect((await rowOf('OldSame', 'a')).isDropped).toBe(true)
      expect((await applySchemaFile(structuredClone(v2))).skipped).toBe(true)
    }, 60_000)
  })

  describe('that a later file brings back', () => {
    it.each([
      ['BackClash', { title: 'b' }],
      ['BackFree', { other: 'b' }],
    ])('get their row, name and values back by id (%s)', async (key, v2) => {
      const v1 = { title: 'a', other: 'b' }
      await applySchemaFile(idFile(key, 1, v1))
      const before = await rowOf(key, 'a')
      const { seedLocalId } = await createNote(key, { title: 'value of a', other: 'value of b' })
      await applySchemaFile(idFile(key, 2, v2))
      await applySchemaFile(idFile(key, 3, v1))
      expect(await rowOf(key, 'a')).toMatchObject({ id: before.id, name: 'title', isDropped: false })
      expect(modelNames(key)).toEqual(['other', 'title'])
      expect(itemValues(await reload(key, seedLocalId))).toEqual({ title: 'value of a', other: 'value of b' })
    }, 60_000)

    it('are found by name when the file gives no id', async () => {
      await applySchemaFile(idFile('BackName', 1, { title: 'a', other: 'b' }))
      const before = await rowOf('BackName', 'a')
      await applySchemaFile(idFile('BackName', 2, { other: 'b' }))
      const { schemaFile } = await applySchemaFile(idFile('BackName', 3, { title: null, other: 'b' }))
      expect(schemaFile.models.BackNameNote.properties.title.id).toBe('BackName-a')
      expect(await rowOf('BackName', 'a')).toMatchObject({ id: before.id, isDropped: false })
    }, 60_000)

    it('keep a local edit', async () => {
      await applySchemaFile(idFile('BackEdit', 1, { title: 'a', other: 'b' }))
      await BaseDb.getAppDb()!
        .update(propertiesTable)
        .set({ isEdited: true, required: true })
        .where(eq(propertiesTable.schemaFileId, 'BackEdit-a'))
      await applySchemaFile(idFile('BackEdit', 2, { title: 'b' }))
      expect((await rowOf('BackEdit', 'a')).isDropped).toBe(true)
      await applySchemaFile(idFile('BackEdit', 3, { title: 'a', other: 'b' }))
      expect(await rowOf('BackEdit', 'a')).toMatchObject({ name: 'title', isDropped: false, isEdited: true, required: true })
    }, 60_000)
  })

  describe('and code', () => {
    const setName = async (key: string, id: string, name: string) => {
      const property = (await ModelProperty.createById(`${key}-${id}`))!
      property.name = name
      await vi.waitFor(async () => expect((await rowOf(key, id)).name).toBe(name), { timeout: WAIT_TIMEOUT_MS })
      await waitForModelPropertyIdle(property)
    }

    it('keeps a property added in code that no version file has yet', async () => {
      await applySchemaFile(idFile('Added', 1, { title: 'a' }))
      const [{ modelId }] = await rowsOf('Added')
      await writePropertyToDb('Added-code', { modelId, name: 'added', dataType: 'Text' })
      await applySchemaFile(idFile('Added', 2, { title: 'a', other: 'b' }))
      expect((await rowOf('Added', 'code')).isDropped).toBe(false)
      expect(modelNames('Added')).toEqual(['added', 'other', 'title'])
    }, 60_000)

    it('renames a property to a dropped one\'s name', async () => {
      await applySchemaFile(idFile('CodeName', 1, { title: 'a', other: 'b' }))
      await applySchemaFile(idFile('CodeName', 2, { other: 'b' }))
      const dropped = await rowOf('CodeName', 'a')
      await setName('CodeName', 'b', 'title')
      expect(await rowOf('CodeName', 'a')).toMatchObject({ name: `title_dropped_${dropped.id}`, isDropped: true })
      expect(modelNames('CodeName')).toEqual(['title'])
    }, 60_000)

    it('adds a property under a dropped one\'s name', async () => {
      await applySchemaFile(idFile('CodeAdd', 1, { title: 'a', other: 'b' }))
      await applySchemaFile(idFile('CodeAdd', 2, { other: 'b' }))
      await ModelProperty.create({ modelName: 'CodeAddNote', modelId: (await rowOf('CodeAdd', 'b')).modelId, name: 'title', dataType: 'Text' } as never)
      await vi.waitFor(() => expect(modelNames('CodeAdd')).toEqual(['other', 'title']), { timeout: WAIT_TIMEOUT_MS })
      expect((await rowsOf('CodeAdd')).filter((row) => row.name === 'title' && !row.isDropped)).toHaveLength(1)
    }, 60_000)

    it("keeps one a model write adds under a dropped one's name through the next init", async () => {
      await applySchemaFile(idFile('ModelAdd', 1, { title: 'a', other: 'b' }))
      const { schemaRecord } = await applySchemaFile(idFile('ModelAdd', 2, { other: 'b' }))
      const dropped = await rowOf('ModelAdd', 'a')
      const properties = { title: { dataType: 'Text' } }
      await writeModelToDb('ModelAdd-note', { modelName: 'ModelAddNote', schemaId: schemaRecord.id!, properties })
      await processSchemaFilesOnce({})
      const title = (await rowsOf('ModelAdd')).find((row) => row.name === 'title')
      expect(title).toMatchObject({ id: dropped.id, isDropped: false })
    }, 60_000)

    it('saveNewVersion does not write one back into the file', async () => {
      await applySchemaFile(idFile('Saved', 1, { title: 'a', other: 'b' }))
      await applySchemaFile(idFile('Saved', 2, { title: 'b' }))
      await setName('Saved', 'b', 'heading')
      const schema = (await Schema.create('Dropped Saved')) as Schema
      const filePath = await schema.saveNewVersion()
      expect(Object.keys((await readSchemaFile(filePath))!.models.SavedNote.properties)).toEqual(['heading'])
      expect((await rowOf('Saved', 'a')).isDropped).toBe(true)
    }, 60_000)
  })

  it('stay when another schema of the model still has them', async () => {
    const other = { ...idFile('Shared', 1, { title: 'a', other: 'b' }), id: 'Shared-schema-2' }
    other.metadata = { ...other.metadata, name: 'Dropped Shared 2' }
    await applySchemaFile(idFile('Shared', 1, { title: 'a', other: 'b' }))
    await applySchemaFile(other)
    await applySchemaFile(idFile('Shared', 2, { other: 'b' }))
    expect((await rowOf('Shared', 'a')).isDropped).toBe(false)
  }, 60_000)

  it('keep a waiting edit out of the item and out of publish', async () => {
    await applySchemaFile(idFile('Waiting', 1, { title: 'a', other: 'b' }))
    const { seedLocalId } = await createNote('Waiting', { other: 'value of b' })
    pauseOutboxDrainForTests(true)
    try {
      await outboxIdleForTests()
      await appendOutboxOp({ seedLocalId, propertyName: 'title', kind: 'set', value: { newValue: 'edited' } })
      await applySchemaFile(idFile('Waiting', 2, { other: 'b' }))
      expect(itemValues(await reload('Waiting', seedLocalId))).toEqual({ other: 'value of b' })
      await drainOutbox()
      expect(itemValues(await reload('Waiting', seedLocalId))).toEqual({ other: 'value of b' })
      expect(await publishKeys(seedLocalId)).toEqual(['other'])
      // The edit is stored on the dropped property, for a file that brings it back
      await applySchemaFile(idFile('Waiting', 3, { title: 'a', other: 'b' }))
      expect(itemValues(await reload('Waiting', seedLocalId))).toEqual({ title: 'edited', other: 'value of b' })
    } finally {
      pauseOutboxDrainForTests(false)
    }
  }, 60_000)
})
