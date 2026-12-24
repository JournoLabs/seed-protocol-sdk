/**
 * An item deleted on this device is left out of listings, but reads by uid still return it: its
 * published record stands, and seeds that relate to it still expand it. `Item.find` and `Item.all`
 * differ the same way.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { eq } from 'drizzle-orm'
import { getSeed, getSeeds, queryBySchema } from '@seedprotocol/query'
import { BaseDb } from '@/db/Db/BaseDb'
import { metadata, seeds, versions } from '@/seedSchema'
import { Item } from '@/Item/Item'
import { importJsonSchema } from '@/imports/json'
import { generateId } from '@/helpers'
import { startItemOutbox } from '@/outbox'
import { registerSeedQueryLocalSource } from '@/query/registerSeedQueryLocalSource'
import type { SchemaFileFormat } from '@/types/import'
import { setupTestEnvironment, teardownTestEnvironment, SETUP_HOOK_TIMEOUT_MS } from '../test-utils/client-init'
import { waitForIdle } from '../test-utils/waitForIdle'

// Browser test files share one database: a per-run prefix keeps these uids apart.
const RUN = Math.random().toString(16).slice(2, 10).padEnd(8, '0')
const uid = (byte: string) => '0x' + RUN + byte.repeat(28)
const SCHEMA_NAME = 'Test Schema Local Query Deleted'
const MODEL = 'LqdeletedPerson'
const POST = 'lqdeleted_post'
const PUBLISHER = '0x' + '1'.repeat(40)
const TIME = 1_700_000_000_000

const DELETED = uid('a1')
const KEPT = uid('b1')
const POST_UID = uid('c1')

describe('local query reads of an item deleted on this device', () => {
  const localIds: Record<string, string> = {}

  /** Gives a created item the uids a publish leaves on its rows. */
  const createPublished = async (seedUid: string, name: string, n: number) => {
    const item = (await Item.create({ modelName: MODEL, schemaName: SCHEMA_NAME, name } as never)) as Item<any>
    await waitForIdle(item, 'Item', 15000)
    const db = BaseDb.getAppDb()
    const seedLocalId = item.seedLocalId
    const versionUid = uid(`d${n}`)
    await db
      .update(seeds)
      .set({ uid: seedUid, attestationCreatedAt: TIME + n, publisher: PUBLISHER })
      .where(eq(seeds.localId, seedLocalId))
    await db
      .update(versions)
      .set({ uid: versionUid, seedUid, attestationCreatedAt: TIME + n, publisher: PUBLISHER })
      .where(eq(versions.seedLocalId, seedLocalId))
    await db
      .update(metadata)
      .set({ uid: uid(`e${n}`), seedUid, versionUid, easDataType: 'string', attestationCreatedAt: TIME + n, publisher: PUBLISHER })
      .where(eq(metadata.seedLocalId, seedLocalId))
    localIds[seedUid] = seedLocalId
    return item
  }

  beforeAll(async () => {
    await setupTestEnvironment({
      testFileUrl: import.meta.url,
      timeout: SETUP_HOOK_TIMEOUT_MS,
      configOverrides: { addresses: [PUBLISHER] },
    })
    const now = new Date().toISOString()
    const file = {
      $schema: 'https://seedprotocol.io/schemas/data-model/v1',
      version: 1,
      id: generateId(),
      metadata: { name: SCHEMA_NAME, createdAt: now, updatedAt: now },
      models: { [MODEL]: { id: generateId(), properties: { name: { id: generateId(), type: 'Text' } } } },
      enums: {},
      migrations: [],
    } as SchemaFileFormat
    await importJsonSchema({ contents: JSON.stringify(file) }, file.version)
    startItemOutbox()
    registerSeedQueryLocalSource({ force: true })

    const deleted = await createPublished(DELETED, 'Ada', 1)
    const kept = await createPublished(KEPT, 'Grace', 2)
    kept.unload()

    const db = BaseDb.getAppDb()
    const ids = { seedLocalId: `lqdel-seed-${RUN}`, versionLocalId: `lqdel-version-${RUN}` }
    const stamps = { publisher: PUBLISHER, attestationCreatedAt: TIME, createdAt: TIME }
    await db.insert(seeds).values({ localId: ids.seedLocalId, uid: POST_UID, type: POST, ...stamps })
    await db.insert(versions).values({
      localId: ids.versionLocalId,
      uid: uid('d3'),
      seedLocalId: ids.seedLocalId,
      seedUid: POST_UID,
      seedType: POST,
      ...stamps,
    })
    await db.insert(metadata).values({
      ...ids,
      localId: `lqdel-metadata-${RUN}`,
      uid: uid('e3'),
      schemaUid: uid('f1'),
      propertyName: 'author_id',
      propertyValue: DELETED,
      easDataType: 'bytes32',
      seedUid: POST_UID,
      versionUid: uid('d3'),
      ...stamps,
    })

    await deleted.destroy()
  }, SETUP_HOOK_TIMEOUT_MS)

  afterAll(async () => {
    await teardownTestEnvironment()
  })

  it('leaves it out of the listing', async () => {
    const { items } = await queryBySchema(MODEL, { source: 'local' })
    expect(items.map((item) => item.seedUid)).toEqual([KEPT])
  })

  // Tests have no network, so an `auto` read that resolves came from the local rows.
  it.each(['local', 'auto'] as const)('returns it by uid with source %s', async (source) => {
    expect((await getSeed(DELETED, { source }))?.data.name).toBe('Ada')
    const read = await getSeeds([DELETED, KEPT], { source })
    expect([...read.values()].map((record) => record.data.name)).toEqual(['Ada', 'Grace'])
  })

  it('still expands it on a seed that relates to it', async () => {
    const post = await getSeed(POST_UID, { source: 'local' })
    expect(post?.data.author).toMatchObject({ name: 'Ada' })
  })

  it('Item.all leaves it out and Item.find returns it', async () => {
    const all = await Item.all(MODEL, false, { includeEas: true })
    expect(all.map((item) => item.seedLocalId)).toEqual([localIds[KEPT]])
    const found = await Item.find({ modelName: MODEL, seedUid: DELETED })
    expect(found?.seedLocalId).toBe(localIds[DELETED])
  })
})
