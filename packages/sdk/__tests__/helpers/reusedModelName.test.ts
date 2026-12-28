import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import { BaseDb } from '@/db/Db/BaseDb'
import { seeds } from '@/seedSchema'
import { models as modelsTable, properties as propertiesTable } from '@/seedSchema/ModelSchema'
import { BaseFileManager } from '@/helpers/FileManager/BaseFileManager'
import { Item } from '@/Item/Item'
import { applySchemaFile, deriveSchemaFileId } from '@/helpers/schemaApply'
import { transformImportToSchemaFile } from '@/imports/json'
import type { JsonImportSchema, SchemaFileFormat } from '@/types/import'
import { setupTestEnvironment, teardownTestEnvironment, SETUP_HOOK_TIMEOUT_MS } from '../test-utils/client-init'
import { cleanupTestSchemaData } from '../test-utils/cleanupTestDb'
import { waitForItemIdle } from '../test-utils/waitForIdle'

/** A file that renames a model by `id` and adds one without an `id` under the old name. */
const testDescribe = typeof window === 'undefined' ? describe : describe.skip

type Models = Record<string, { id?: string; props: Record<string, string | null> }>

const file = (key: string, version: number, models: Models): SchemaFileFormat => {
  const now = new Date().toISOString()
  return {
    $schema: 'https://seedprotocol.io/schemas/data-model/v1',
    version,
    id: `${key}-schema`,
    metadata: { name: `Reused ${key}`, createdAt: now, updatedAt: now },
    models: Object.fromEntries(
      Object.entries(models).map(([name, { id, props }]) => [
        `${key}${name}`,
        {
          ...(id && { id }),
          properties: Object.fromEntries(
            Object.entries(props).map(([prop, propId]) => [prop, { ...(propId && { id: propId }), type: 'Text' }]),
          ),
        },
      ]),
    ),
    enums: {},
    migrations: [],
  } as SchemaFileFormat
}

/** The models' rows as `{ [name]: { id, fileId, props: { [name]: id } } }`. */
const stored = async (key: string, names: string[]) => {
  const db = BaseDb.getAppDb()!
  const models = await db.select().from(modelsTable).where(inArray(modelsTable.name, names.map((name) => key + name)))
  const out: Record<string, { id: number; fileId: string; props: Record<string, string> }> = {}
  for (const model of models) {
    const props = await db.select().from(propertiesTable).where(eq(propertiesTable.modelId, model.id))
    out[model.name.slice(key.length)] = {
      id: model.id,
      fileId: model.schemaFileId,
      props: Object.fromEntries(props.map((p: { name: string; schemaFileId: string }) => [p.name, p.schemaFileId])),
    }
  }
  return out
}

testDescribe('a new model without an id under the old name of a renamed one', () => {
  beforeAll(async () => {
    await setupTestEnvironment({ testFileUrl: import.meta.url, timeout: SETUP_HOOK_TIMEOUT_MS })
  }, SETUP_HOOK_TIMEOUT_MS)

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await cleanupTestSchemaData({ items: true })
  })

  afterAll(async () => {
    await teardownTestEnvironment()
  })

  it.each([
    ['first', 'First', ['Author', 'Writer']],
    ['last', 'Last', ['Writer', 'Author']],
  ])('gets its own id and properties, listed %s', async (_order, key, order) => {
    // No ids in v1, so both models' properties derive from the same names
    const v1 = await applySchemaFile(file(key, 1, { Author: { props: { name: null, bio: null } } }))
    const { id: modelId, properties } = v1.schemaFile.models[`${key}Author`]
    const before = (await stored(key, ['Author'])).Author
    const note = (await Item.create({ modelName: `${key}Author`, schemaName: `Reused ${key}`, name: 'Ada' } as never)) as Item<any>
    await waitForItemIdle(note)

    // `bio` leaves the renamed model in the same version: its dropped row still has its id
    const v2: Models = {
      Writer: { id: modelId, props: { name: properties.name.id! } },
      Author: { props: { name: null, bio: null } },
    }
    await applySchemaFile(file(key, 2, Object.fromEntries(order.map((name) => [name, v2[name]]))))
    const after = await stored(key, ['Author', 'Writer'])
    expect(after.Writer).toMatchObject({ id: before.id, fileId: modelId })
    expect(after.Writer.props.name).toBe(before.props.name)
    expect(after.Author.id).not.toBe(before.id)
    expect(Object.keys(after.Author.props).sort()).toEqual(['bio', 'name'])
    expect(Object.values(before.props)).not.toContain(after.Author.props.name)
    const [seed] = await BaseDb.getAppDb()!.select().from(seeds).where(eq(seeds.localId, note.seedLocalId))
    expect(seed).toMatchObject({ type: `${key.toLowerCase()}_writer`, modelFileId: modelId })

    // Assigned once: the next version without the ids keeps them
    await applySchemaFile(file(key, 3, { ...v2, Author: { props: { name: null, bio: null, site: null } } }))
    expect((await stored(key, ['Author'])).Author).toMatchObject({ id: after.Author.id, props: after.Author.props })
  }, 60_000)

  it("keeps the renamed model's property ids when the file leaves them out", async () => {
    await applySchemaFile(file('Props', 1, { Author: { id: 'Props-m', props: { name: 'Props-name' } } }))
    await applySchemaFile(file('Props', 2, { Writer: { id: 'Props-m', props: { name: null } }, Author: { props: { name: null } } }))
    const after = await stored('Props', ['Author', 'Writer'])
    expect(after.Writer.props).toEqual({ name: 'Props-name' })
    expect(after.Author.props.name).not.toBe('Props-name')
  }, 60_000)

  it('is repaired in a stored file where 0.8.6 gave both models one id', async () => {
    const v2 = () => file('Shared', 2, { Writer: { id: 'Shared-m', props: { name: 'Shared-n' } }, Author: { props: { name: null } } })
    await applySchemaFile(file('Shared', 1, { Author: { id: 'Shared-m', props: { name: 'Shared-n' } } }))
    const before = (await stored('Shared', ['Author'])).Author
    const { filePath } = await applySchemaFile(file('Shared', 2, { Author: { id: 'Shared-m', props: { name: 'Shared-n' } } }))
    const both = { id: 'Shared-m', props: { name: 'Shared-n' } }
    await BaseFileManager.saveFile(filePath!, JSON.stringify(file('Shared', 2, { Writer: both, Author: both })))

    await applySchemaFile(v2())
    const after = await stored('Shared', ['Author', 'Writer'])
    expect(after.Writer.id).toBe(before.id)
    expect(after.Author.id).not.toBe(before.id)
    expect((await applySchemaFile(v2())).skipped).toBe(true)
  }, 60_000)

  // rdf's withSchemaIds checks the same vector (packages/rdf/__tests__/schemaIds.test.ts).
  it('gets the ids @seedprotocol/rdf derives', () => {
    const text = (id?: string) => ({ ...(id && { id }), type: 'Text' })
    const { models } = transformImportToSchemaFile({
      name: 'Blog',
      models: {
        Post: { properties: { title: text() } },
        Article: { id: '313a8733b8', properties: { title: text('d594dfebd3') } },
      },
    } as unknown as JsonImportSchema)
    expect(models.Post.id).toBe(deriveSchemaFileId('Blog', 'Post', '2'))
    expect([models.Post.id, models.Post.properties.title.id]).toEqual(['74afd10c50', 'f6dbf495e8'])
  })
})
