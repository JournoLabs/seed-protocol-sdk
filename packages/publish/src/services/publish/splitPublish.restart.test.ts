// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  keccak256,
  toHex,
  type Address,
  type Hex,
} from 'viem'
import { entryPoint06Address } from 'viem/account-abstraction'

/**
 * A split publish under a host `nonceKey` (ADR 0036) resumed by a new client on the same Seed
 * database file, as a server host that restarts between parts does: part 1 lands, the client goes
 * away before the next part, and a new client on the same files finishes the publish. Each "process"
 * is a fresh module graph (`vi.resetModules`) over one database; the chain and the blob store are
 * fakes that outlive both, as the real ones would.
 */

const MANAGED = '0x00000000000000000000000000000000000000aa' as Address
const SIGNER = '0x00000000000000000000000000000000000000bb' as Address
const NONCE_KEY = 'job:restart-1'
const SCHEMA_NAME = 'Test Schema getPublishPayload'
const ESTIMATE_PER_REQUEST = 1_000_000n
/** Two requests' estimates, with headroom, fit; three don't. */
const MAX_PUBLISH_GAS = 3_000_000n

/** What outlives a "process": the chain, the blob store, and what the test watches. */
const world = vi.hoisted(() => ({
  /** EntryPoint nonce keys a UserOp landed under. */
  spentKeys: new Set<bigint>(),
  receipts: new Map<string, unknown>(),
  /** The local ids each multiPublish sent, in order. */
  sends: [] as string[][],
  /** Seed uids the fake EAS created, by request local id. */
  seedUids: new Map<string, string[]>(),
  nextUid: 0,
  /** While set, the estimate for the part after the first never answers: the process "dies". */
  stopAfterFirstPart: false,
  onStoppedAfterFirstPart: undefined as (() => void) | undefined,
  /** The data item signer each blob store prepare got. */
  prepareSigners: [] as unknown[],
  storedIds: new Set<string>(),
  /** While set, blob store prepare never answers. */
  holdPrepare: false,
  onPrepareHeld: undefined as (() => void) | undefined,
}))

vi.mock('~/helpers/chainClient', async (importOriginal) => {
  const real = await importOriginal<typeof import('~/helpers/chainClient')>()
  const { decodeFunctionData } = await import('viem')
  const { multiPublishAbi } = await import('~/helpers/abi/publisher')
  const estimateGas = async ({ data }: { data: Hex }) => {
    if (world.stopAfterFirstPart && world.sends.length >= 1) {
      world.onStoppedAfterFirstPart?.()
      return new Promise<bigint>(() => {})
    }
    const { args } = decodeFunctionData({ abi: multiPublishAbi, data })
    return BigInt((args[0] as unknown[]).length) * ESTIMATE_PER_REQUEST
  }
  const readContract = async ({ functionName, args }: { functionName: string; args: [Address, bigint] }) => {
    if (functionName !== 'getNonce') throw new Error(`unexpected read ${functionName}`)
    const [, key] = args
    return (key << 64n) | (world.spentKeys.has(key) ? 1n : 0n)
  }
  const receipt = async (hash: string) => {
    const r = world.receipts.get(hash)
    if (!r) throw new Error(`no receipt for ${hash}`)
    return r
  }
  return {
    ...real,
    getPublishPublicClient: () =>
      ({
        estimateGas,
        readContract,
        getTransactionReceipt: ({ hash }: { hash: string }) => receipt(hash),
        waitForTransactionReceipt: ({ hash }: { hash: string }) => receipt(hash),
        getBlock: async () => ({ timestamp: 1_800_000_000n, gasLimit: 30_000_000n }),
        getBlockNumber: async () => 100n,
        getCode: async () => '0x6080',
      }) as never,
    waitForPublishReceipt: (hash: Hex) => receipt(hash) as never,
    isContractDeployed: async () => true,
    getAccountCodeKind: async () => 'contract' as const,
    getPublishBlockNumber: async () => 100n,
    getBlockTimestampMs: async () => 1_800_000_000_000,
  }
})
vi.mock('~/helpers/verifyPublishChain', () => ({ verifyPublishChain: async () => {} }))
vi.mock('~/services/publish/helpers/ensureEasSchemas', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/services/publish/helpers/ensureEasSchemas')>()),
  ensureEasSchemasForItem: async () => {},
}))
vi.mock('~/helpers/ensureAutomationSessionKey', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/helpers/ensureAutomationSessionKey')>()),
  isAutomationSessionActive: async () => false,
}))
vi.mock('~/helpers/ensureManagedAccountEasConfigured', () => ({
  ensureManagedAccountEasConfigured: async () => {},
  assertManagedAccountEasMatchesConfig: async () => {},
}))
vi.mock('~/helpers/executorModuleReadiness', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/helpers/executorModuleReadiness')>()),
  simulateCallFromAccount: async () => {},
  assertExecutorModuleReadyForAccount: async () => {},
}))
vi.mock('~/helpers/multiPublishRoute', () => ({ assertMultiPublishRouted: async () => {} }))
vi.mock('~/services/arweaveL1Finalize/enqueue', () => ({
  enqueueArweaveL1FinalizeJobsFromPublishContext: async () => {},
}))

/** The fake EAS: one Attested log per seed, version and property slot, in multiPublish's order. */
async function multiPublishReceipt(data: Hex, eas: Address, attester: Address) {
  const { multiPublishAbi } = await import('~/helpers/abi/publisher')
  const { easAbi } = await import('~/helpers/abi/eas')
  const { args } = decodeFunctionData({ abi: multiPublishAbi, data })
  const requests = args[0] as Array<{
    localId: string
    seedUid: Hex
    seedSchemaUid: Hex
    versionUid: Hex
    versionSchemaUid: Hex
    listOfAttestations: Array<{ schema: Hex; data: unknown[] }>
  }>
  const zero = /^0x0*$/
  const logs: Array<{ address: Address; topics: Hex[]; data: Hex }> = []
  const attest = (schema: Hex) => {
    const uid = keccak256(toHex(`uid ${++world.nextUid}`))
    logs.push({
      address: eas,
      topics: encodeEventTopics({
        abi: easAbi,
        eventName: 'Attested',
        args: { recipient: MANAGED, attester, schemaUID: schema },
      }) as Hex[],
      data: encodeAbiParameters([{ type: 'bytes32' }], [uid]),
    })
    return uid
  }
  // The contract creates every seed and version first, then attests the properties.
  for (const r of requests) {
    if (zero.test(r.seedUid)) {
      const uid = attest(r.seedSchemaUid)
      world.seedUids.set(r.localId, [...(world.seedUids.get(r.localId) ?? []), uid])
    }
    if (zero.test(r.versionUid)) attest(r.versionSchemaUid)
  }
  for (const r of requests) for (const a of r.listOfAttestations) for (const _ of a.data) attest(a.schema)
  return { localIds: requests.map((r) => r.localId), logs }
}

const blobStore = {
  id: 'memory',
  usesUploadApi: false,
  async prepare(uploads: unknown[], ctx: { dataItemSigner?: unknown }) {
    world.prepareSigners.push(ctx.dataItemSigner)
    if (world.holdPrepare) {
      world.onPrepareHeld?.()
      return new Promise<never>(() => {})
    }
    const ids = uploads.map(() => keccak256(toHex(`blob ${++world.nextUid}`)).slice(2, 45))
    for (const id of ids) world.storedIds.add(id)
    return { ids }
  },
  async send() {},
  async assertStored(ids: string[]) {
    for (const id of ids) if (!world.storedIds.has(id)) throw new Error(`blob ${id} not stored`)
  },
}

/** A SeedSigner (brandSigner's brand is a registered symbol, so every module graph knows it). */
const dataItemSigner = {
  address: '0x00000000000000000000000000000000000000dd',
  signMessage: async () => '0x' as Hex,
  [Symbol.for('seedprotocol.SeedSigner')]: true,
}

type Published = { seedLocalId: string; seedUid: string; attestationUids?: string[] }

/** One client and its publish package on the shared database: a process of the host. */
async function startProcess(project: string) {
  vi.resetModules()
  const sdk = await import('@seedprotocol/sdk')
  const helpers = await import('../../../../sdk/__tests__/test-utils/getPublishPayloadIntegrationHelpers')
  const publish = await import('~/index')
  const { brandSigner, brandTxSender } = await import('~/helpers/seedSigner')
  // navigator.locks is per process in Node: a new process starts with no publish locks held.
  const { fakeLockManager } = await import('../../../test-utils/fakeLockManager')
  const { setPublishLockManagerForTests } = await import('~/services/publishManager/publishLocks')
  setPublishLockManagerForTests(fakeLockManager().locks)

  const published: Published[] = []
  publish.initPublish({
    rpcUrl: 'http://127.0.0.1:9/rpc',
    useModularExecutor: true,
    maxPublishGas: MAX_PUBLISH_GAS,
    blobStore: blobStore as never,
    dataItemSigner: dataItemSigner as never,
    onPublished: (result: Published) => {
      published.push(result)
    },
  })
  const eas = publish.getPublishConfig().easContractAddress as Address

  await sdk.client.init({ config: { filesDir: path.join(project, '.seed') }, addresses: [MANAGED] })
  // The schema's model and property schema uids, as ensureEasSchemasForItem would register them.
  if (!(await sdk.Schema.all()).some((s) => (s.metadata?.name ?? s.schemaName) === SCHEMA_NAME)) {
    await helpers.createGetPublishPayloadTestSchema()
  } else {
    await helpers.ensureModelUidsForGetPublishPayloadTest()
    await helpers.ensurePropertySchemaUidsForGetPublishPayloadTest(helpers.getGetPublishPayloadTestSchema())
  }

  const wallet = {
    kind: 'modular' as const,
    signer: brandSigner({ address: SIGNER, signMessage: async () => '0x' as Hex }),
    txSender: brandTxSender({
      address: MANAGED,
      pinsNonceOn: entryPoint06Address,
      sendTransaction: async (tx: { data?: Hex; nonceKey?: bigint }) => {
        const { localIds, logs } = await multiPublishReceipt(tx.data!, eas, MANAGED)
        const transactionHash = keccak256(toHex(`tx ${world.sends.length}`))
        world.sends.push(localIds)
        if (tx.nonceKey !== undefined) world.spentKeys.add(tx.nonceKey)
        world.receipts.set(transactionHash, { status: 'success', transactionHash, blockNumber: 100n, logs })
        return { transactionHash }
      },
    }),
  }

  return { sdk, helpers, publish, wallet, published }
}

type Process = Awaited<ReturnType<typeof startProcess>>

/** A Post whose author, tags and Html body are drafts: five units, so three parts. */
async function createDraftPost({ sdk, helpers }: Process) {
  sdk.setGetPublisherForNewSeeds(async () => MANAGED)
  const author = await sdk.Item.create({ modelName: 'Author', schemaName: SCHEMA_NAME, name: 'Ada' })
  const tags = []
  for (const label of ['one', 'two']) {
    tags.push(await sdk.Item.create({ modelName: 'Tag', schemaName: SCHEMA_NAME, label }))
  }
  const post = await sdk.Item.create({
    modelName: 'Post',
    schemaName: SCHEMA_NAME,
    title: 'Split across a restart',
    author: author.seedLocalId,
    tagIds: tags.map((t) => t.seedLocalId),
  })
  await helpers.waitForPropertyInstances(post)
  const body = post.allProperties['bodyHtml']!
  body.value = '<p>Body</p>'
  await body.save()
  return post
}

const waitFor = async (check: () => boolean, ms = 20_000) => {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 25))
  }
}

let project: string
let originalCwd: string

beforeEach(() => {
  originalCwd = process.cwd()
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'seed-split-restart-')))
  process.chdir(project)
  Object.assign(world, {
    spentKeys: new Set(),
    receipts: new Map(),
    sends: [],
    seedUids: new Map(),
    stopAfterFirstPart: false,
    onStoppedAfterFirstPart: undefined,
    prepareSigners: [],
    storedIds: new Set(),
    holdPrepare: false,
    onPrepareHeld: undefined,
  })
})

afterEach(async () => {
  const { client } = await import('@seedprotocol/sdk')
  if (client.getService().getSnapshot().status !== 'stopped') await client.stop()
  process.chdir(originalCwd)
  fs.rmSync(project, { recursive: true, force: true })
})

/** Starts the publish in the first process and ends that process once part 1 has recorded. */
async function landFirstPartThenStop(first: Process, onStopped?: (post: { seedLocalId: string }) => void | Promise<void>) {
  const post = await createDraftPost(first)
  await first.publish.setPublishWallet(first.wallet)
  await first.publish.PublishManager.ready()
  world.stopAfterFirstPart = true
  const stopped = new Promise<void>((resolve) => {
    world.onStoppedAfterFirstPart = resolve
  })
  const run = await first.publish.PublishManager.createPublish(post, MANAGED, first.wallet, { nonceKey: NONCE_KEY })
  expect(run).toBeDefined()
  await stopped
  expect(world.sends).toHaveLength(1)
  await onStopped?.(post)
  world.stopAfterFirstPart = false
  await first.sdk.client.stop()
  return post.seedLocalId
}

/** Every request local id sent, across parts. */
const sentLocalIds = () => world.sends.flat()

describe('a split publish under a host nonceKey, resumed by a new client on the same database', () => {
  it(
    'a run restored at load finishes the parts left, each Seed created once',
    async () => {
      const seedLocalId = await landFirstPartThenStop(await startProcess(project))
      const partOne = world.sends[0]!

      const second = await startProcess(project)
      // Restore waits for a wallet that publishes as the run's address.
      await second.publish.setPublishWallet(second.wallet)
      await second.publish.PublishManager.ready()
      type Progress = { partsSent?: number; expectedParts?: number }
      const restored = second.publish.PublishManager.getPublish(seedLocalId)!
      const progress: Progress[] = []
      const watch = (s: { context: Progress }) => progress.push({ partsSent: s.context.partsSent, expectedParts: s.context.expectedParts })
      watch(restored.getSnapshot())
      restored.subscribe(watch)
      const post = await second.sdk.Item.find({ seedLocalId })
      expect(post?.seedLocalId).toBe(seedLocalId)

      // The restored run is publishing the Post, so a new Publish starts nothing.
      const blocker = await second.publish.PublishManager.publishBlocker(seedLocalId)
      expect(blocker).toBe('running')
      expect(
        await second.publish.PublishManager.createPublish(post!, MANAGED, second.wallet, { nonceKey: NONCE_KEY }),
      ).toBeUndefined()

      await waitFor(() => second.published.length > 0)
      const [result] = second.published
      expect(result!.seedLocalId).toBe(seedLocalId)

      // Part 1 wasn't sent again, and the Post's part went out last.
      expect(world.sends.length).toBeGreaterThan(1)
      expect(world.sends.slice(1).flat().some((id) => partOne.includes(id))).toBe(false)
      expect(world.sends.at(-1)).toContain(seedLocalId)
      // Each Seed was created once.
      for (const [localId, uids] of world.seedUids) expect(uids, localId).toHaveLength(1)
      expect(new Set(sentLocalIds()).size).toBe(sentLocalIds().length)
      // onPublished lists part 1's uids too.
      const partOneSeedUids = partOne.map((id) => world.seedUids.get(id)![0]!)
      for (const uid of partOneSeedUids) expect(result!.attestationUids).toContain(uid)
      expect(result!.seedUid).toBe(world.seedUids.get(seedLocalId)![0])

      // The restored run has part 1 counted from the start, and ends with every part sent. The
      // local estimate expected fewer parts than the RPC estimates cut, so expectedParts rose.
      expect(progress[0]!.partsSent).toBe(1)
      expect(progress.every((p) => p.partsSent! >= 1 && p.expectedParts! > 1)).toBe(true)
      expect(progress.at(-1)).toEqual({ partsSent: world.sends.length, expectedParts: world.sends.length })
    },
    60_000,
  )

  it(
    'a new Publish after the host stopped the run goes on from the next part and signs with the config signer',
    async () => {
      const first = await startProcess(project)
      const seedLocalId = await landFirstPartThenStop(first, async (post) => {
        // The host gives up waiting and stops the run: its row is interrupted, not restored.
        first.publish.PublishManager.stopPublish(post.seedLocalId)
      })
      const partOne = world.sends[0]!
      world.prepareSigners = []

      const second = await startProcess(project)
      await second.publish.setPublishWallet(second.wallet)
      await second.publish.PublishManager.ready()
      const post = await second.sdk.Item.find({ seedLocalId })
      expect(await second.publish.PublishManager.publishBlocker(seedLocalId)).toBe('none')

      const run = await second.publish.PublishManager.createPublish(post!, MANAGED, second.wallet, {
        nonceKey: NONCE_KEY,
      })
      expect(run).toBeDefined()
      const counted: Array<number | undefined> = []
      run!.subscribe((s: { context: { partsSent?: number } }) => counted.push(s.context.partsSent))
      await waitFor(() => second.published.length > 0)
      // checking counted the part the stopped run recorded under the key.
      expect(counted.find((n) => n !== undefined)).toBe(1)
      expect(counted.at(-1)).toBe(world.sends.length)

      expect(world.sends.slice(1).flat().some((id) => partOne.includes(id))).toBe(false)
      expect(world.sends.at(-1)).toContain(seedLocalId)
      for (const [localId, uids] of world.seedUids) expect(uids, localId).toHaveLength(1)
      for (const id of partOne) expect(second.published[0]!.attestationUids).toContain(world.seedUids.get(id)![0])
      // Given no signer, the run signs its uploads with the config's (part 1 already stored the Html body's).
      const { context } = run!.getSnapshot() as { context: { dataItemSigner?: { address?: string } } }
      expect(context.dataItemSigner?.address).toBe(dataItemSigner.address)
    },
    60_000,
  )

  it(
    'a run stopped before restore has ended sends no more parts',
    async () => {
      const seedLocalId = await landFirstPartThenStop(await startProcess(project))

      const second = await startProcess(project)
      await second.publish.setPublishWallet(second.wallet)
      const ready = second.publish.PublishManager.ready()
      second.publish.PublishManager.stopPublish(seedLocalId)
      await ready
      const run = second.publish.PublishManager.getPublish(seedLocalId)
      if (run) await waitFor(() => second.published.length > 0)

      expect(world.sends).toHaveLength(1)
      expect(run).toBeUndefined()
      const rows = await second.sdk.BaseDb.getAppDb()!.select().from(second.sdk.publishProcesses)
      expect(rows.map((row: { status: string }) => row.status)).toEqual(['interrupted'])
    },
    60_000,
  )

  it(
    'a run restored before its uploads signs them with the config signer',
    async () => {
      const first = await startProcess(project)
      const post = await createDraftPost(first)
      await first.publish.setPublishWallet(first.wallet)
      await first.publish.PublishManager.ready()
      world.holdPrepare = true
      const held = new Promise<void>((resolve) => {
        world.onPrepareHeld = resolve
      })
      await first.publish.PublishManager.createPublish(post, MANAGED, first.wallet, { nonceKey: NONCE_KEY })
      await held
      world.holdPrepare = false
      world.prepareSigners = []
      await first.sdk.client.stop()

      const second = await startProcess(project)
      await second.publish.setPublishWallet(second.wallet)
      await second.publish.PublishManager.ready()
      await waitFor(() => second.published.length > 0)
      expect(world.prepareSigners).toEqual([dataItemSigner])
      for (const [localId, uids] of world.seedUids) expect(uids, localId).toHaveLength(1)
    },
    60_000,
  )
})
