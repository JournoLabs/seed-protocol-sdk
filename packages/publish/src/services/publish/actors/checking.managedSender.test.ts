import { describe, expect, mock, test } from 'bun:test'
import { createActor, createMachine } from 'xstate'
import { RelatedItemUnpublishedError } from '../../../../../sdk/src/db/read/publishErrors'
import { TEST_TIMEOUT_MS, waitUntilOrThrow } from '../../../../test-utils/waitUntil'

/**
 * A registered wallet that sends as a ManagedAccount (createManagedAccountTxSender) skips the
 * in-app wallet prep that deploys the account. An undeployed one is refused in checking, before
 * schemas are registered or anything is uploaded, rather than failing at the attestation.
 */
const MANAGED = '0x' + '5'.repeat(40)
const ADMIN = '0x' + 'a'.repeat(40)

const harness = {
  codeKind: 'none' as 'none' | 'eip7702-delegated' | 'contract',
  /** Calls to ensureEasSchemasForItem, which registers schemas with transactions. */
  schemaRegistrations: 0,
}

const realConfig = await import('~/config')
const realChainClient = await import('~/helpers/chainClient')
mock.module('@seedprotocol/sdk', () => ({
  assertLocalDbChain: async () => {},
  isItemOwned: async () => true,
  validateItemForPublish: async () => ({ isValid: true, errors: [], payload: [] }),
  summarizePublishUploads: async () => ({ uploadCount: 0, uploadBytes: 0, uploadSizes: [], unpublishedRelatedItems: [], uploadTargets: [] }),
  RelatedItemUnpublishedError,
}))
mock.module('~/helpers/chainClient', () => ({
  ...realChainClient,
  getAccountCodeKind: async () => harness.codeKind,
}))
mock.module('~/helpers/publishWalletRegistry', () => ({ getPublishWallet: () => null }))
mock.module('~/helpers/nonceKeyParts', () => ({
  recordedPublishParts: async () => [],
  partsSentUnderNonceKey: async () => 0,
}))
mock.module('../helpers/itemNeedsArweave', () => ({ itemNeedsArweaveUpload: async () => false }))
mock.module('../helpers/ensureEasSchemas', () => ({
  ensureEasSchemasForItem: async () => {
    harness.schemaRegistrations += 1
  },
}))
mock.module('../../sponsorStatus/sponsorStatus', () => ({ confirmSelfPayIfSponsorLow: async () => {} }))
mock.module('~/config', () => ({
  ...realConfig,
  getPublishConfig: () => ({ useModularExecutor: true, useDirectEas: false }),
}))
mock.module('../../../helpers/chainConfig', () => ({ getPublishChainName: () => 'test chain' }))
mock.module('../../../helpers/verifyPublishChain', () => ({ verifyPublishChain: async () => {} }))

/** A createManagedAccountTxSender wallet: signs as its admin, sends as the ManagedAccount. */
const managedSender = { signer: { address: ADMIN }, txSender: { address: MANAGED }, kind: 'modular' as const }

let n = 0
const runChecking = async (address: string, publishWallet: unknown) => {
  const { checking } = await import('./checking')
  const events: { type: string; attestationStrategy?: string; error?: Error & { code?: string } }[] = []
  const machine = createMachine({
    invoke: {
      src: checking,
      input: {
        context: { item: { seedLocalId: `managed-seed${++n}` }, wallet: publishWallet, address, publishMode: 'patch' },
      },
    },
    on: { '*': { actions: ({ event }) => events.push(event as never) } },
  })
  const actor = createActor(machine).start()
  try {
    await waitUntilOrThrow(() => events.length > 0, 'the checking verdict')
  } finally {
    actor.stop()
  }
  return events[0]!
}

describe('checking: a registered wallet that sends as a ManagedAccount', () => {
  test('an undeployed ManagedAccount is refused before schemas are registered', async () => {
    harness.codeKind = 'none'
    harness.schemaRegistrations = 0
    const verdict = await runChecking(MANAGED, managedSender)
    expect(verdict.type).toBe('checkingFailed')
    expect(verdict.error?.code).toBe('MANAGED_ACCOUNT_NOT_DEPLOYED')
    expect(verdict.error?.message).toContain(MANAGED)
    expect(harness.schemaRegistrations).toBe(0)
  }, TEST_TIMEOUT_MS)

  test('a deployed ManagedAccount publishes through multiPublish', async () => {
    harness.codeKind = 'contract'
    harness.schemaRegistrations = 0
    try {
      const verdict = await runChecking(MANAGED, managedSender)
      expect(verdict.type).toBe('skipArweave')
      expect(verdict.attestationStrategy).toBe('multiPublish')
      expect(harness.schemaRegistrations).toBe(1)
    } finally {
      harness.codeKind = 'none'
    }
  }, TEST_TIMEOUT_MS)
})
