import { describe, expect, mock, test } from 'bun:test'
import { createActor, createMachine } from 'xstate'
import {
  RelatedItemUnpublishedError,
  type UnpublishedRelatedItem,
} from '../../../../../sdk/src/db/read/publishErrors'
import { TEST_TIMEOUT_MS, waitUntilOrThrow } from '../../../../test-utils/waitUntil'

/**
 * Publishing an item that references an unpublished (revoked) item fails in the checking step,
 * before EAS schemas are registered or anything is uploaded or attested.
 */
const harness = {
  unpublished: [] as UnpublishedRelatedItem[],
  isItemOwned: async () => true,
  assertLocalDbChain: async () => {},
}
const ensureEasSchemasForItem = mock(async () => {})
const validateItemForPublish = mock(async () => ({ isValid: true, errors: [], payload: [] }))

const realConfig = await import('~/config')
const realChainClient = await import('~/helpers/chainClient')
mock.module('@seedprotocol/sdk', () => ({
  assertLocalDbChain: () => harness.assertLocalDbChain(),
  isItemOwned: () => harness.isItemOwned(),
  validateItemForPublish,
  summarizePublishUploads: async () => ({ uploadCount: 0, uploadBytes: 0, uploadSizes: [], unpublishedRelatedItems: harness.unpublished, uploadTargets: [] }),
  RelatedItemUnpublishedError,
}))
mock.module('~/helpers/chainClient', () => ({
  ...realChainClient,
  getAccountCodeKind: async () => 'contract',
  readUntil: async <T,>(read: () => Promise<T>) => read(),
}))
mock.module('../helpers/itemNeedsArweave', () => ({ itemNeedsArweaveUpload: async () => false }))
mock.module('../helpers/ensureEasSchemas', () => ({ ensureEasSchemasForItem }))
mock.module('~/config', () => ({ ...realConfig, getPublishConfig: () => ({ useModularExecutor: true }) }))
mock.module('~/helpers/publishWalletRegistry', () => ({ getPublishWallet: () => null }))
mock.module('../../../helpers/chainConfig', () => ({ getPublishChainName: () => 'test chain' }))
mock.module('../../../helpers/verifyPublishChain', () => ({ verifyPublishChain: async () => {} }))

const startChecking = async (seedLocalId: string) => {
  const { checking } = await import('./checking')
  const events: { type: string; errors?: { field?: string; message: string; code?: string }[] }[] = []
  const machine = createMachine({
    invoke: {
      src: checking,
      input: {
        context: {
          item: { seedLocalId },
          wallet: {},
          address: '0x' + '1'.repeat(40),
          publishMode: 'patch',
        },
      },
    },
    on: { '*': { actions: ({ event }) => events.push(event as any) } },
  })
  return { actor: createActor(machine).start(), events }
}

const runChecking = async (seedLocalId: string) => {
  const { actor, events } = await startChecking(seedLocalId)
  try {
    // checking sends exactly one event (its verdict) and then finishes.
    await waitUntilOrThrow(() => events.length > 0, `the checking actor's verdict for ${seedLocalId}`)
  } finally {
    actor.stop()
  }
  return events
}

describe('checking: references to unpublished items', () => {
  test('fails validation, naming the items, before registering schemas', async () => {
    harness.unpublished = [
      { propertyName: 'author', modelName: 'Author', seedLocalId: 'authorLocal1', seedUid: '0x' + 'a'.repeat(64) },
    ]
    ensureEasSchemasForItem.mockClear()
    const events = await runChecking('postLocal01')
    expect(events.map((e) => e.type)).toEqual(['validationFailed'])
    expect(events[0]!.errors).toEqual([
      expect.objectContaining({ field: 'author', code: 'related_item_unpublished' }),
    ])
    expect(events[0]!.errors![0]!.message).toContain('authorLocal1')
    expect(ensureEasSchemasForItem).not.toHaveBeenCalled()
  }, TEST_TIMEOUT_MS)

  test('goes ahead when nothing referenced is unpublished', async () => {
    harness.unpublished = []
    ensureEasSchemasForItem.mockClear()
    const events = await runChecking('postLocal02')
    expect(events.map((e) => e.type)).toEqual(['skipArweave'])
    expect(ensureEasSchemasForItem).toHaveBeenCalled()
  }, TEST_TIMEOUT_MS)
})

describe('checking: one run per seed', () => {
  test('a refused run leaves the seed held by the run still checking it', async () => {
    harness.unpublished = []
    let release = () => {}
    harness.assertLocalDbChain = () => new Promise<void>((resolve) => (release = resolve))
    const first = await startChecking('postLocal03')
    await Bun.sleep(0)
    harness.assertLocalDbChain = async () => {}
    try {
      expect((await runChecking('postLocal03')).map((e) => e.type)).toEqual(['redundantPublishProcess'])
      expect((await runChecking('postLocal03')).map((e) => e.type)).toEqual(['redundantPublishProcess'])
      release()
      await waitUntilOrThrow(() => first.events.length > 0, 'the first run')
      expect(first.events.map((e) => e.type)).toEqual(['skipArweave'])
    } finally {
      first.actor.stop()
    }
    expect((await runChecking('postLocal03')).map((e) => e.type)).toEqual(['skipArweave'])
  }, TEST_TIMEOUT_MS)

  test('a run stopped while its ownership is read does not hold the seed', async () => {
    harness.unpublished = []
    let owned = (_: boolean) => {}
    harness.isItemOwned = () => new Promise<boolean>((resolve) => (owned = resolve))
    // Never settles: the stopped run gets no further, whatever it holds
    harness.assertLocalDbChain = () => new Promise<void>(() => {})
    const stopped = await startChecking('postLocal04')
    stopped.actor.stop()
    owned(true)
    await Bun.sleep(0)
    harness.isItemOwned = async () => true
    harness.assertLocalDbChain = async () => {}
    expect((await runChecking('postLocal04')).map((e) => e.type)).toEqual(['skipArweave'])
  }, TEST_TIMEOUT_MS)
})
