import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'

/**
 * A running publish attests only as the address it runs as (#89, ADR 0038). When the attestation
 * would go out with a registered wallet that doesn't publish as the run's address, or with none,
 * nothing is sent: the run lets its lock go with its row `in_progress`, as a takeover by the wrong
 * wallet does, and resumes once a wallet that publishes as that address registers.
 */
const realSdk = await import('@seedprotocol/sdk')
const realSavePublish = await import('./actors/savePublish')
const realUtils = await import('../publish/actors/utils')
const realResolve = await import('../../helpers/resolvePublishWallet')
let registered: () => { txSender: { address: string } } | null = () => null

const gate = () => {
  let open = () => {}
  const closed = new Promise<void>((resolve) => (open = resolve))
  return { closed, open }
}
/** Holds every reconcile (its read of open attempts) until opened. */
let attemptsGate: Promise<void> = Promise.resolve()
const interrupted: string[] = []
/** seedLocalId → the address of each wallet an attestation of it was about to send with. */
const sent = new Map<string, string[]>()

mock.module('@seedprotocol/sdk', () => ({
  ...realSdk,
  findOpenPublishAttempts: async () => {
    await attemptsGate
    return []
  },
  announcePublishLockTaken: () => {},
  onPublishLockTaken: () => () => {},
}))
mock.module('./actors/savePublish', () => ({
  ...realSavePublish,
  markInProgressPublishInterrupted: async (seedLocalId: string) => void interrupted.push(seedLocalId),
}))
mock.module('../publish/actors/utils', () => ({
  ...realUtils,
  waitForItem: async (seedLocalId: string) => ({ seedLocalId, unload: () => {} }),
}))
// The direct EAS attestation picks its sender here, just before it builds and sends the
// transactions: recorded, then stopped, so the run parks as after a failed send.
mock.module('../../helpers/resolvePublishWallet', () => ({
  ...realResolve,
  resolvePublishWallet: (source: { wallet?: { txSender?: { address?: string } }; item?: { seedLocalId?: string } }) => {
    // As the real one does with these stand-in wallets: the run's own, else the registered one.
    const address = source.wallet?.txSender?.address ?? registered()?.txSender.address
    if (!address) throw new Error('test: no wallet')
    const seedLocalId = source.item?.seedLocalId ?? '?'
    sent.set(seedLocalId, [...(sent.get(seedLocalId) ?? []), address])
    throw new Error('test: stopped at the send')
  },
}))

const { BaseDb } = realSdk
const { setConfigRef } = await import('../../config')
const { PublishManager } = await import('./index')
const { watchForTakeover } = await import('./takeover')
const { publishLockHolder, publishLockName, setPublishLockManagerForTests } = await import('./publishLocks')
const { TEST_TIMEOUT_MS, waitUntilOrThrow } = await import('../../../test-utils/waitUntil')
const { fakeLockManager } = await import('../../../test-utils/fakeLockManager')
const { isRestoredRunId } = await import('./actors/restoredRunIds')
const { clearPublishWallet, getPublishWallet, setPublishWallet } = await import('../../helpers/publishWalletRegistry')
registered = getPublishWallet

const origReady = BaseDb.isAppDbReady.bind(BaseDb)
const origGet = BaseDb.getAppDb.bind(BaseDb)

type Row = { seedLocalId: string; status: string; updatedAt: number; persistedSnapshot: string }

/** seedLocalId → its `publish_processes` row. Saves write it; reads answer with the row of the seed asked for. */
const rows = new Map<string, Row>()
let lastSeed = ''
const db = () => {
  const chain: Record<string, unknown> = {}
  for (const method of ['select', 'from', 'orderBy', 'limit']) chain[method] = () => chain
  // Every query in these tests names one seed; the test sets which before it can run.
  chain.where = () => chain
  chain.then = (onFulfilled?: (r: unknown[]) => unknown, onRejected?: (e: unknown) => unknown) =>
    Promise.resolve(rows.has(lastSeed) ? [rows.get(lastSeed)] : []).then(onFulfilled, onRejected)
  chain.update = () => ({
    set: (values: Partial<Row>) => ({
      where: async () => {
        const row = rows.get(lastSeed)
        if (row) Object.assign(row, values)
      },
    }),
  })
  chain.insert = () => ({ values: async () => {} })
  return chain
}

const PUBLISHER = '0x00000000000000000000000000000000000000aB'
const OTHER_ACCOUNT = '0x00000000000000000000000000000000000000cD'

/** A publish another tab was attesting (direct to EAS) when it closed: restore parks it and retries. */
const savedRow = (seedLocalId: string): Row => ({
  seedLocalId,
  status: 'in_progress',
  updatedAt: 1,
  persistedSnapshot: JSON.stringify({
    status: 'active',
    value: 'creatingAttestationsDirectToEas',
    children: {},
    context: {
      item: { seedLocalId, modelName: 'Post' },
      address: PUBLISHER,
      publishRunId: `run-${seedLocalId}`,
      attestationStrategy: 'directEas',
      arweaveTransactions: [],
      publishUploads: [],
    },
  }),
})

/** A publish wallet that publishes as `address`. Not awaited: registering waits for an SDK client. */
const useWallet = (address: string) =>
  void setPublishWallet({
    signer: { address },
    txSender: { address },
    publisherAddress: address,
  } as unknown as import('../../helpers/publishWalletRegistry').PublishWalletSession)

const fake = fakeLockManager()
const runHere = (seedLocalId: string) => PublishManager.getService().getSnapshot().context.publishProcesses.get(seedLocalId)
const valueOf = (seedLocalId: string) => String((runHere(seedLocalId)?.getSnapshot() as { value?: unknown } | undefined)?.value)
const savedValueOf = (seedLocalId: string) =>
  String((JSON.parse(rows.get(seedLocalId)!.persistedSnapshot) as { value?: unknown }).value)
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

/** Has this tab take the seed's publish over from a tab that closes, and waits for the run. */
async function takeOverHere(seedLocalId: string): Promise<void> {
  lastSeed = seedLocalId
  rows.set(seedLocalId, savedRow(seedLocalId))
  fake.otherTab.hold(publishLockName(seedLocalId))
  watchForTakeover(seedLocalId)
  fake.otherTab.release(publishLockName(seedLocalId))
  await waitUntilOrThrow(() => runHere(seedLocalId) !== undefined, 'the publish to resume here')
}

beforeAll(async () => {
  process.env.SEED_PUBLISH_RESTORE_WAIT_MS = '0'
  setConfigRef({ uploadApiBaseUrl: 'http://127.0.0.1:9', rpcUrl: 'https://example.invalid/rpc' })
  setPublishLockManagerForTests(fake.locks)
  BaseDb.isAppDbReady = () => true
  BaseDb.getAppDb = db as unknown as typeof BaseDb.getAppDb
  useWallet(PUBLISHER)
  await PublishManager.ready()
})

afterAll(async () => {
  PublishManager.stopAll()
  await clearPublishWallet()
  setPublishLockManagerForTests(undefined)
  BaseDb.isAppDbReady = origReady
  BaseDb.getAppDb = origGet
  delete process.env.SEED_PUBLISH_RESTORE_WAIT_MS
})

describe('a running publish attests only as the address it runs as', () => {
  test('a wallet switched mid-run without stopAll sends nothing; the publish resumes when the right wallet registers', async () => {
    const seed = 'seed-switched-mid-run'
    const reconcile = gate()
    attemptsGate = reconcile.closed
    try {
      useWallet(PUBLISHER)
      await takeOverHere(seed)
      await waitUntilOrThrow(() => valueOf(seed) === 'reconcilingAttestations', 'the retry to reconcile')

      // The host registers another account and doesn't stop the publish.
      useWallet(OTHER_ACCOUNT)
      reconcile.open()

      await waitUntilOrThrow(() => runHere(seed) === undefined, 'the run to stop here')
      await waitUntilOrThrow(async () => (await publishLockHolder(seed)) === 'none', 'the lock to be let go')
      expect(sent.get(seed)).toBeUndefined()
      expect(interrupted).not.toContain(seed)
      expect(rows.get(seed)!.status).toBe('in_progress')
      // Saved where it stopped, so whichever tab resumes it reconciles before it sends.
      expect(savedValueOf(seed)).toBe('creatingAttestationsDirectToEas')

      useWallet(PUBLISHER)
      await waitUntilOrThrow(() => sent.get(seed)?.length === 1, 'the attestation to be sent')
      expect(sent.get(seed)).toEqual([PUBLISHER])
    } finally {
      attemptsGate = Promise.resolve()
    }
  }, TEST_TIMEOUT_MS)

  test('a retry with no wallet sends nothing; the publish resumes when a wallet that publishes as its address registers', async () => {
    const seed = 'seed-retry-without-wallet'
    useWallet(PUBLISHER)
    await takeOverHere(seed)
    await waitUntilOrThrow(() => sent.get(seed)?.length === 1, 'the first attestation to be sent')
    await waitUntilOrThrow(() => valueOf(seed) === 'attestationFailureRecoverableDirectToEas', 'the run to park')
    // Handed to the manager, the run is no longer one waiting to be.
    expect(isRestoredRunId(`run-${seed}`)).toBe(false)

    await clearPublishWallet()
    PublishManager.retryAttestations(seed)

    await waitUntilOrThrow(() => runHere(seed) === undefined, 'the run to stop here')
    await waitUntilOrThrow(async () => (await publishLockHolder(seed)) === 'none', 'the lock to be let go')
    expect(sent.get(seed)).toHaveLength(1)
    expect(rows.get(seed)!.status).toBe('in_progress')

    // Another account sends nothing either.
    useWallet(OTHER_ACCOUNT)
    await settle()
    expect(runHere(seed)).toBeUndefined()
    expect(sent.get(seed)).toHaveLength(1)

    useWallet(PUBLISHER)
    await waitUntilOrThrow(() => sent.get(seed)?.length === 2, 'the attestation to be sent again')
    expect(sent.get(seed)).toEqual([PUBLISHER, PUBLISHER])
  }, TEST_TIMEOUT_MS)

  test('without Web Locks the run waits in place for the wallet', async () => {
    const seed = 'seed-no-web-locks'
    useWallet(PUBLISHER)
    await takeOverHere(seed)
    await waitUntilOrThrow(() => valueOf(seed) === 'attestationFailureRecoverableDirectToEas', 'the run to park')

    setPublishLockManagerForTests(undefined)
    try {
      await clearPublishWallet()
      PublishManager.retryAttestations(seed)
      await settle()
      // Nothing to hand over and no takeover to resume it: the run stays, and sends nothing.
      expect(runHere(seed)).toBeDefined()
      expect(valueOf(seed)).toBe('creatingAttestationsDirectToEas')
      expect(sent.get(seed)).toHaveLength(1)

      useWallet(OTHER_ACCOUNT)
      await settle()
      expect(sent.get(seed)).toHaveLength(1)

      useWallet(PUBLISHER)
      await waitUntilOrThrow(() => sent.get(seed)?.length === 2, 'the attestation to be sent')
    } finally {
      setPublishLockManagerForTests(fake.locks)
    }
  }, TEST_TIMEOUT_MS)
})

const { attestingWallet } = await import('../publish/helpers/attestingWallet')
const { ethers } = await import('ethers')
const { fromEthersWallet } = await import('../../helpers/seedSigner')

describe('which wallet an attestation sends with', () => {
  const session = (address: string, extra: Record<string, unknown> = {}) =>
    ({ signer: { address }, txSender: { address }, publisherAddress: address, ...extra }) as unknown as NonNullable<
      ReturnType<typeof getPublishWallet>
    >

  test("a wallet the host passed the run is used as given, whatever is registered", () => {
    const own = fromEthersWallet(ethers.Wallet.createRandom())
    void setPublishWallet(session(OTHER_ACCOUNT))
    expect(attestingWallet({ address: PUBLISHER, wallet: own })).toBe(own)
  })

  test('the registered wallet a run started with attests while it stays registered', () => {
    // Registering waits for an SDK client, but the session is set at once.
    // A smart account route can publish as an address the session doesn't list.
    const started = fromEthersWallet(ethers.Wallet.createRandom())
    void setPublishWallet(started as unknown as NonNullable<ReturnType<typeof getPublishWallet>>)
    expect(attestingWallet({ address: PUBLISHER, wallet: started, walletFromRegistry: true })).toBe(started)

    void setPublishWallet(session(OTHER_ACCOUNT))
    expect(attestingWallet({ address: PUBLISHER, wallet: started, walletFromRegistry: true })).toBeUndefined()
  })

  test('a registered wallet that owns the address attests; none, or another account, does not', () => {
    const owner = session(OTHER_ACCOUNT, { ownedAddresses: [PUBLISHER.toLowerCase()] })
    void setPublishWallet(owner)
    expect(attestingWallet({ address: PUBLISHER })).toBe(owner)
    void clearPublishWallet()
    expect(attestingWallet({ address: PUBLISHER })).toBeUndefined()
  })
})

const { walletForAttestation } = await import('../publish/helpers/attestingWallet')
const { getPublishManagerRef, setPublishManagerRef } = await import('./publishManagerRef')

describe('a restored run the manager does not hold yet', () => {
  const pendingRun = { address: PUBLISHER, item: { seedLocalId: 'seed-pending' }, publishRunId: 'run-pending' } as never

  /** Answers 'pending', as the manager does for a restored run before restore or takeover hands it over. */
  async function withPendingManager<T>(run: () => Promise<T>): Promise<T> {
    const real = getPublishManagerRef()!
    setPublishManagerRef({ ...real, leaveForWallet: () => 'pending' })
    try {
      return await run()
    } finally {
      setPublishManagerRef(real)
    }
  }

  test('sends with a wallet that publishes as its address once one registers', async () => {
    await clearPublishWallet()
    await withPendingManager(async () => {
      const chosen = walletForAttestation(pendingRun, new AbortController().signal)
      await settle()
      useWallet(PUBLISHER)
      expect(await chosen).toBe(getPublishWallet()!)
    })
  }, TEST_TIMEOUT_MS)

  test('gives up, sending nothing, when it is never handed over', async () => {
    await clearPublishWallet()
    const { setSystemTime } = await import('bun:test')
    await withPendingManager(async () => {
      try {
        const chosen = walletForAttestation(pendingRun, new AbortController().signal)
        await settle()
        setSystemTime(new Date(Date.now() + 11_000))
        await expect(chosen).rejects.toThrow('never handed to the publish manager')
      } finally {
        setSystemTime()
      }
    })
  }, TEST_TIMEOUT_MS)
})
