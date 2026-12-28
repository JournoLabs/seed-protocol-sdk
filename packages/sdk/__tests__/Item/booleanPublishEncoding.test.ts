import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { Item } from '@/Item/Item'
import { Model } from '@/Model/Model'
import { importJsonSchema } from '@/imports/json'
import { generateId } from '@/helpers'
import { BaseDb } from '@/db/Db/BaseDb'
import { createNewItem } from '@/db/write/createNewItem'
import { metadata } from '@/seedSchema/MetadataSchema'
import { waitForEntityReady } from '@/helpers/entity/entityLifecycle'
import { PublishValidationFailedError } from '@/db/read/getPublishPayload'
import { decodeEasData } from '@seedprotocol/eas'
import type { SchemaFileFormat } from '@/types/import'
import { setupTestEnvironment, teardownTestEnvironment, SETUP_HOOK_TIMEOUT_MS } from '../test-utils/client-init'
import {
  ensureModelUidsForGetPublishPayloadTest,
  ensurePropertySchemaUidsForGetPublishPayloadTest,
} from '../test-utils/getPublishPayloadIntegrationHelpers'
import { waitForPropertyInstances } from '../test-utils/waitForIdle'
import { WAIT_TIMEOUT_MS } from '../test-utils/timeouts'

// ADR 0041: a Boolean publishes only as true or false; a stored value that is neither fails.
const SCHEMA_NAME = 'Test Schema boolean publish encoding'

const schema = {
  $schema: 'https://seedprotocol.io/schemas/data-model/v1',
  version: 1,
  id: generateId(),
  metadata: { name: SCHEMA_NAME, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  models: {
    FlagArticle: {
      id: generateId(),
      properties: {
        title: { id: generateId(), type: 'Text' },
        featured: { id: generateId(), type: 'Boolean' },
      },
    },
  },
  enums: {},
  migrations: [],
} as SchemaFileFormat

const testDescribe = typeof window === 'undefined' ? describe : describe.skip

testDescribe('Boolean publish encoding (ADR 0041)', () => {
  beforeAll(async () => {
    await setupTestEnvironment({ testFileUrl: import.meta.url, timeout: SETUP_HOOK_TIMEOUT_MS })
    await importJsonSchema({ contents: JSON.stringify(schema) }, schema.version)
    await ensureModelUidsForGetPublishPayloadTest(['FlagArticle'], SCHEMA_NAME)
    await ensurePropertySchemaUidsForGetPublishPayloadTest(schema)
    await waitForEntityReady(Model.create('FlagArticle', SCHEMA_NAME, { waitForReady: false }), {
      timeout: WAIT_TIMEOUT_MS,
    })
  }, SETUP_HOOK_TIMEOUT_MS)

  afterAll(async () => {
    await teardownTestEnvironment()
  })

  const loadArticle = async (seedLocalId: string) => {
    const item = (await Item.find({ seedLocalId, modelName: 'FlagArticle' }))!
    await waitForEntityReady(item, { timeout: WAIT_TIMEOUT_MS })
    await waitForPropertyInstances(item)
    return item
  }

  /** An article whose stored `featured` row holds `stored`, as a synced or older row could. */
  const articleWithStoredFeatured = async (stored: string) => {
    const { seedLocalId } = await createNewItem({ modelName: 'FlagArticle', title: 't', featured: true } as any)
    await BaseDb.getAppDb()!
      .update(metadata)
      .set({ propertyValue: stored })
      .where(and(eq(metadata.seedLocalId, seedLocalId), eq(metadata.propertyName, 'featured')))
    return loadArticle(seedLocalId)
  }

  const attestedFeatured = async (item: Item<any>) => {
    const payload: any[] = await item.getPublishPayload([])
    const att = payload.flatMap((p) => p.listOfAttestations ?? []).find((a: any) => a._propertyName === 'featured')
    expect(att).toBeDefined()
    return decodeEasData('bool featured', att.data[0].data)[0]!.value
  }

  it.each([
    [true, true],
    [false, false],
  ])('%s attests under bool featured as %s', async (input, expected) => {
    const created = await Item.create({ modelName: 'FlagArticle', title: 't', featured: input } as any)
    await waitForEntityReady(created, { timeout: WAIT_TIMEOUT_MS })
    expect(await attestedFeatured(await loadArticle(created.seedLocalId!))).toBe(expected)
  }, 60000)

  it.each([
    ['true', true],
    ['1', true],
    ['false', false],
    ['0', false],
  ])('a stored %j attests %s', async (stored, expected) => {
    expect(await attestedFeatured(await articleWithStoredFeatured(stored))).toBe(expected)
  }, 60000)

  it.each(['yes', 'TRUE', 'on'])('a stored %j fails with publish_invalid_boolean', async (stored) => {
    const item = await articleWithStoredFeatured(stored)
    const error = await item.getPublishPayload([]).then(
      () => undefined,
      (e) => e,
    )
    expect(error).toBeInstanceOf(PublishValidationFailedError)
    expect(error.validationErrors).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'featured', code: 'publish_invalid_boolean' })]),
    )
  }, 60000)
})
