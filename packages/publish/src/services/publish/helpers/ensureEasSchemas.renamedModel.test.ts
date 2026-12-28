import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { BaseEasClient, seedSchemaUid } from '@seedprotocol/eas'
import {
  BaseDb,
  Item,
  applyPropertyAttestationUidsFromPublish,
  generateId,
  importJsonSchema,
  metadata,
  seeds,
  versions,
} from '@seedprotocol/sdk'
import { getPendingRetractions } from '../../../../../sdk/src/db/read/getPropertyClear'
import { getPublishPayload } from '../../../../../sdk/src/db/read/getPublishPayload'
import {
  setupTestEnvironment,
  teardownTestEnvironment,
  SETUP_HOOK_TIMEOUT_MS,
} from '../../../../../sdk/__tests__/test-utils/client-init'
import {
  randomUid,
  UNPUBLISH_TEST_PUBLISHER,
} from '../../../../../sdk/__tests__/test-utils/getPublishPayloadIntegrationHelpers'
import { waitForPropertyInstances } from '../../../../../sdk/__tests__/test-utils/waitForIdle'
import { EasSchemasNotRegisteredError } from '~/errors'
import { brandSigner, brandTxSender, type PublishWallet } from '~/helpers/seedSigner'
import { setConfigRef, type PublishConfig } from '~/config'

/**
 * Publishing after a model with published items is renamed (ADR 0043): a published item stays under
 * its Seed's schema, which is all an automation key needs registered, and a List of the renamed
 * model attests under the new name. The chain and the EAS indexer are stubbed.
 */

const RESOLVER = '0x0000000000000000000000000000000000000000' as const
const MANAGED = '0x1111111111111111111111111111111111111111' as const
const SESSION = '0x2222222222222222222222222222222222222222' as const
const uidOf = (definition: string) => seedSchemaUid(definition).toLowerCase()
const onChain = new Set([uidOf('bytes32 schemaId,string name'), uidOf('bytes32 version')])

vi.mock('~/helpers/schemaRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/helpers/schemaRegistry')>()),
  getSchemaRecord: async (uid: string) =>
    onChain.has(uid.toLowerCase()) ? { uid, resolver: RESOLVER, revocable: true, schema: '' } : null,
}))
vi.mock('~/helpers/ensureAutomationSessionKey', () => ({ isAutomationSessionActive: async () => true }))

const automation: PublishWallet = {
  signer: brandSigner({ address: SESSION, signMessage: async () => '0x' as `0x${string}` }),
  txSender: brandTxSender({
    address: SESSION,
    sendTransaction: async () => {
      throw new Error('an automation key must not send here')
    },
  }),
}

const SCHEMA_NAME = 'Test Schema ensureEasSchemas renamed'
const ids = { schema: generateId(), author: generateId(), name: generateId(), book: generateId(), title: generateId(), authors: generateId() }
const file = (version: number, model: string, previousNames?: string[]) => ({
  $schema: 'https://seedprotocol.io/schemas/data-model/v1',
  version,
  id: ids.schema,
  metadata: { name: SCHEMA_NAME, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
  models: {
    [model]: { id: ids.author, ...(previousNames && { previousNames }), properties: { penName: { id: ids.name, type: 'Text' } } },
    PrBook: {
      id: ids.book,
      properties: { bookTitle: { id: ids.title, type: 'Text' }, authors: { id: ids.authors, type: 'List', ref: model } },
    },
  },
  enums: {},
  migrations: [],
})

type AnyItem = Awaited<ReturnType<typeof Item.create>>
const db = () => BaseDb.getAppDb()

const requestOf = async (item: AnyItem) =>
  (await getPublishPayload(item as never, [], { publishMode: 'patch' })).find((p) => p.localId === item.seedLocalId)!

/** Records a publish of the item the way the publish package does after its receipts. */
async function recordPublish(item: AnyItem, secondsAgo: number) {
  const request = await requestOf(item)
  const seedUid = item.seedUid ?? randomUid()
  const [version] = await db().select().from(versions).where(eq(versions.seedLocalId, item.seedLocalId!))
  const versionUid = version!.uid ?? randomUid()
  await db()
    .update(seeds)
    .set({ uid: seedUid, schemaUid: request.seedSchemaUid, publisher: UNPUBLISH_TEST_PUBLISHER })
    .where(eq(seeds.localId, item.seedLocalId!))
  await db().update(versions).set({ uid: versionUid, seedUid }).where(eq(versions.seedLocalId, item.seedLocalId!))
  await applyPropertyAttestationUidsFromPublish({
    seedLocalId: item.seedLocalId!,
    attestationCreatedAtMs: Date.now() - secondsAgo * 1000,
    versionUid,
    pairs: request.listOfAttestations.map((a: any) => ({
      schemaUid: a.schema,
      attestationUid: randomUid(),
      propertyName: a._propertyName,
      metadataLocalId: a._metadataLocalId,
    })),
  })
  item.getService().send({ type: 'updateContext', seedUid, latestVersionUid: versionUid })
}

describe('publishing after a model rename', () => {
  const restore: Array<() => void> = []
  let author: AnyItem
  let book: AnyItem

  const create = async (modelName: string, values: object) => {
    const item = await Item.create({ schemaName: SCHEMA_NAME, modelName, ...values } as any)
    await waitForPropertyInstances(item as any)
    return item
  }
  const save = async (item: AnyItem, key: string, value: unknown) => {
    const property = item.allProperties[key]!
    property.value = value
    await property.save()
  }

  beforeAll(async () => {
    await setupTestEnvironment({
      testFileUrl: import.meta.url,
      timeout: SETUP_HOOK_TIMEOUT_MS,
      configOverrides: { addresses: [UNPUBLISH_TEST_PUBLISHER] },
    })
    const spy = vi.spyOn(BaseEasClient, 'getEasClient').mockReturnValue({ request: async () => ({ schemas: [] }) } as never)
    restore.push(() => spy.mockRestore())
    setConfigRef({} as PublishConfig)
    restore.push(() => setConfigRef(null))

    for (const definition of [
      'bytes32 pr_author',
      'bytes32 pr_book',
      'string pen_name',
      'string book_title',
      'bytes32[] author_pr_author_ids',
    ]) {
      onChain.add(uidOf(definition))
    }
    const { ensureEasSchemasForItem } = await import('./ensureEasSchemas')
    await importJsonSchema({ contents: JSON.stringify(file(1, 'PrAuthor')) }, 1)
    author = await create('PrAuthor', { penName: 'Ada' })
    await ensureEasSchemasForItem(author as never, automation, { managedAddress: MANAGED })
    await recordPublish(author, 100)
    book = await create('PrBook', { bookTitle: 'Notes', authors: [author.seedUid] })
    await ensureEasSchemasForItem(book as never, automation, { managedAddress: MANAGED })
    await recordPublish(book, 90)

    await importJsonSchema({ contents: JSON.stringify(file(2, 'PrWriter', ['PrAuthor'])) }, 2)
  }, SETUP_HOOK_TIMEOUT_MS)

  afterAll(async () => {
    restore.forEach((r) => r())
    await teardownTestEnvironment()
  })

  it("publishes an edit of a published item under its Seed's schema, with nothing new registered", async () => {
    const { ensureEasSchemasForItem } = await import('./ensureEasSchemas')
    expect(author.modelName).toBe('PrWriter')
    await save(author, 'penName', 'Ada L.')
    await ensureEasSchemasForItem(author as never, automation, { managedAddress: MANAGED })
    const request = await requestOf(author)
    expect(request.seedUid).toBe(author.seedUid)
    expect(request.seedSchemaUid.toLowerCase()).toBe(uidOf('bytes32 pr_author'))
    await recordPublish(author, 80)
  }, 60_000)

  it("needs the new name's schema for a new item", async () => {
    const { ensureEasSchemasForItem } = await import('./ensureEasSchemas')
    const item = await create('PrWriter', { penName: 'Grace' })
    const publish = () => ensureEasSchemasForItem(item as never, automation, { managedAddress: MANAGED })
    await expect(publish()).rejects.toBeInstanceOf(EasSchemasNotRegisteredError)
    await expect(publish()).rejects.toMatchObject({ message: expect.stringContaining('bytes32 pr_writer') })
    onChain.add(uidOf('bytes32 pr_writer'))
    await publish()
    expect((await requestOf(item)).seedSchemaUid.toLowerCase()).toBe(uidOf('bytes32 pr_writer'))
  }, 60_000)

  it('attests a List edited after the rename under the new name, and retracts both', async () => {
    const { ensureEasSchemasForItem } = await import('./ensureEasSchemas')
    await save(book, 'authors', [author.seedUid, randomUid()])
    const publish = () => ensureEasSchemasForItem(book as never, automation, { managedAddress: MANAGED })
    await expect(publish()).rejects.toMatchObject({ message: expect.stringContaining('bytes32[] author_pr_writer_ids') })
    onChain.add(uidOf('bytes32[] author_pr_writer_ids'))
    await publish()
    const request = await requestOf(book)
    expect(request.listOfAttestations.map((a: any) => a.schema.toLowerCase())).toEqual([uidOf('bytes32[] author_pr_writer_ids')])
    await recordPublish(book, 70)

    // Both attestations are live on the one Version, under two schemas
    const rows = (await db().select().from(metadata).where(eq(metadata.seedLocalId, book.seedLocalId!))).filter(
      (row: any) => row.refValueType === 'list' || /^\[/.test(row.propertyValue ?? ''),
    )
    expect(new Set(rows.map((row: any) => row.schemaUid?.toLowerCase()))).toEqual(
      new Set([uidOf('bytes32[] author_pr_author_ids'), uidOf('bytes32[] author_pr_writer_ids')]),
    )
    await book.allProperties.authors!.clear({ retract: true })
    const retractions = await getPendingRetractions({ seedLocalId: book.seedLocalId, seedUid: book.seedUid })
    expect(retractions.flatMap((r) => r.attestations.map((a) => a.schemaUid.toLowerCase())).sort()).toEqual(
      [uidOf('bytes32[] author_pr_author_ids'), uidOf('bytes32[] author_pr_writer_ids')].sort(),
    )
  }, 60_000)

  it("republishes an unpublished item under its Seed's schema", async () => {
    const { ensureEasSchemasForItem } = await import('./ensureEasSchemas')
    const now = Math.floor(Date.now() / 1000)
    await db().update(seeds).set({ revokedAt: now }).where(eq(seeds.localId, author.seedLocalId!))
    await db().update(versions).set({ revokedAt: now }).where(eq(versions.seedLocalId, author.seedLocalId!))
    await db().update(metadata).set({ revokedAt: now }).where(eq(metadata.seedLocalId, author.seedLocalId!))
    onChain.delete(uidOf('bytes32 pr_writer'))
    await ensureEasSchemasForItem(author as never, automation, { managedAddress: MANAGED })
    const request = await requestOf(author)
    expect(request.seedSchemaUid.toLowerCase()).toBe(uidOf('bytes32 pr_author'))
  }, 60_000)
})
