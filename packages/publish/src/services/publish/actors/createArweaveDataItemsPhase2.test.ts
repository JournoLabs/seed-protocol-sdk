import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as getPublishUploadDataModule from '../helpers/getPublishUploadData'
import { executeCreateArweaveDataItems } from './createArweaveDataItems'
import type { PublishMachineContext } from '../../../types'

vi.mock('~/config', () => ({
  getPublishConfig: vi.fn(() => ({
    signDataItems: async (uploads: { versionLocalId: string; itemPropertyName: string }[]) =>
      uploads.map((u) => ({
        transaction: { id: `tx-${u.versionLocalId}` },
        versionId: u.versionLocalId,
        modelName: u.itemPropertyName,
      })),
    dataItemSigner: undefined,
  })),
}))

describe('executeCreateArweaveDataItems, phase 2', () => {
  beforeEach(() => {
    vi.spyOn(getPublishUploadDataModule, 'getPublishUploadData').mockResolvedValue([])
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('calls getPublishUploadData with onlyHtmlStorageSeedLocalIds', async () => {
    const item = {
      seedLocalId: 'parent1',
      getPublishUploads: () => [],
    } as unknown as PublishMachineContext['item']

    await executeCreateArweaveDataItems({
      item,
      htmlEmbeddedDeferredHtmlSeedLocalIds: ['htmlSeedA', 'htmlSeedB'],
    } as PublishMachineContext, 2)

    expect(getPublishUploadDataModule.getPublishUploadData).toHaveBeenCalledWith(
      item,
      expect.objectContaining({
        onlyHtmlStorageSeedLocalIds: ['htmlSeedA', 'htmlSeedB'],
      }),
    )
  })

  it('forwards arweaveUploadTags when set on context', async () => {
    const item = {
      seedLocalId: 'parent1',
      getPublishUploads: () => [],
    } as unknown as PublishMachineContext['item']

    await executeCreateArweaveDataItems({
      item,
      htmlEmbeddedDeferredHtmlSeedLocalIds: ['h1'],
      arweaveUploadTags: [{ name: 'App-Name', value: 'Test' }],
    } as PublishMachineContext, 2)

    expect(getPublishUploadDataModule.getPublishUploadData).toHaveBeenCalledWith(
      item,
      expect.objectContaining({
        arweaveUploadTags: [{ name: 'App-Name', value: 'Test' }],
      }),
    )
  })

  it('returns empty result when phase-2 upload list is empty', async () => {
    const item = {
      seedLocalId: 'parent1',
      getPublishUploads: () => [],
    } as unknown as PublishMachineContext['item']

    const out = await executeCreateArweaveDataItems({
      item,
      htmlEmbeddedDeferredHtmlSeedLocalIds: ['h1'],
    } as PublishMachineContext, 2)

    expect(out.arweaveTransactions).toEqual([])
    expect(out.publishUploads).toEqual([])
    expect(out.signedDataItems).toBeUndefined()
    expect(out.bundlerUploadNotNeeded).toBe(true)
  })

  it('signs non-empty upload list via signDataItems from config', async () => {
    vi.spyOn(getPublishUploadDataModule, 'getPublishUploadData').mockResolvedValue([
      {
        blob: new Blob([new Uint8Array([1, 2, 3])]),
        tags: [],
        itemPropertyName: 'bodyHtml',
        itemPropertyLocalId: 'pl1',
        seedLocalId: 'htmlStorage1',
        versionLocalId: 'v1',
      },
    ] as Awaited<ReturnType<typeof getPublishUploadDataModule.getPublishUploadData>>)

    const item = {
      seedLocalId: 'parent1',
      getPublishUploads: () => [],
    } as unknown as PublishMachineContext['item']

    const out = await executeCreateArweaveDataItems({
      item,
      htmlEmbeddedDeferredHtmlSeedLocalIds: ['h1'],
    } as PublishMachineContext, 2)

    expect(out.arweaveTransactions).toHaveLength(1)
    expect(out.arweaveTransactions[0]!.transaction.id).toBe('tx-v1')
    expect(out.publishUploads[0]!.seedLocalId).toBe('htmlStorage1')
  })
})
