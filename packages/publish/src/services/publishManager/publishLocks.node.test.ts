import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { BaseDb } from '@seedprotocol/sdk'
import { createActor, setup } from 'xstate'
import { setConfigRef } from '../../config'
import { restoreFromDb } from './actors/restoreFromDb'
import {
  isHoldingPublishLock,
  onPublishLockHolderChange,
  publishLockHolder,
  publishLockName,
  releasePublishLock,
  releaseAllPublishLocks,
  setPublishLockManagerForTests,
  tryHoldPublishLock,
  waitForPublishLock,
} from './publishLocks'
import { TEST_TIMEOUT_MS, waitUntilOrThrow } from '../../../test-utils/waitUntil'
import { fakeLockManager } from '../../../test-utils/fakeLockManager'

const origReady = BaseDb.isAppDbReady.bind(BaseDb)
const origGet = BaseDb.getAppDb.bind(BaseDb)

afterEach(() => {
  setPublishLockManagerForTests(undefined)
  BaseDb.isAppDbReady = origReady
  BaseDb.getAppDb = origGet
})

afterAll(() => {
  setPublishLockManagerForTests(undefined)
  delete process.env.SEED_PUBLISH_RESTORE_WAIT_MS
  delete process.env.SEED_PUBLISH_RESTORE_POLL_MS
})

describe('publish locks', () => {
  test('a tab holds a seed until it releases it; another tab is refused meanwhile', async () => {
    const { locks, otherTab, heldNames } = fakeLockManager()
    setPublishLockManagerForTests(locks)

    expect(await tryHoldPublishLock('seed-a')).toBe(true)
    expect(await tryHoldPublishLock('seed-a')).toBe(true) // already ours
    expect(heldNames.has(publishLockName('seed-a'))).toBe(true)

    otherTab.hold(publishLockName('seed-b'))
    expect(await tryHoldPublishLock('seed-b')).toBe(false)
    expect(isHoldingPublishLock('seed-b')).toBe(false)

    releaseAllPublishLocks()
    expect(isHoldingPublishLock('seed-a')).toBe(false)
    // The lock manager frees the name once the held callback's promise settles.
    await waitUntilOrThrow(
      () => !heldNames.has(publishLockName('seed-a')),
      'the lock manager to free seed-a after releaseAllPublishLocks',
    )
  }, TEST_TIMEOUT_MS)

  test("publishLockHolder says whether this tab, another tab or no tab runs a seed's publish", async () => {
    const { locks, otherTab } = fakeLockManager()
    setPublishLockManagerForTests(locks)

    expect(await tryHoldPublishLock('seed-here')).toBe(true)
    otherTab.hold(publishLockName('seed-elsewhere'))

    expect(await publishLockHolder('seed-here')).toBe('here')
    expect(await publishLockHolder('seed-elsewhere')).toBe('other-tab')
    expect(await publishLockHolder('seed-idle')).toBe('none')

    // The tab running seed-elsewhere closes: the row stays in progress, but no tab runs it.
    otherTab.release(publishLockName('seed-elsewhere'))
    expect(await publishLockHolder('seed-elsewhere')).toBe('none')

    releasePublishLock('seed-here')
    expect(await publishLockHolder('seed-here')).toBe('none')
  }, TEST_TIMEOUT_MS)

  test('publishLockHolder answers here without Web Locks, where every tab runs its own publishes', async () => {
    setPublishLockManagerForTests(undefined)
    expect(await tryHoldPublishLock('seed-anywhere')).toBe(true)
    expect(await publishLockHolder('seed-anywhere')).toBe('here')
  }, TEST_TIMEOUT_MS)

  test('waitForPublishLock holds the lock once the tab holding it lets go', async () => {
    const { locks, otherTab } = fakeLockManager()
    setPublishLockManagerForTests(locks)
    otherTab.hold(publishLockName('seed-closing'))

    const waited = waitForPublishLock('seed-closing', new AbortController().signal)
    expect(await publishLockHolder('seed-closing')).toBe('other-tab')

    otherTab.release(publishLockName('seed-closing'))
    expect(await waited).toBe(true)
    expect(await publishLockHolder('seed-closing')).toBe('here')
    releasePublishLock('seed-closing')
  }, TEST_TIMEOUT_MS)

  test('waitForPublishLock resolves false when aborted, and leaves nothing waiting', async () => {
    const { locks, otherTab } = fakeLockManager()
    setPublishLockManagerForTests(locks)
    otherTab.hold(publishLockName('seed-busy'))

    const abort = new AbortController()
    const waited = waitForPublishLock('seed-busy', abort.signal)
    abort.abort()
    expect(await waited).toBe(false)
    expect((await locks.query()).pending).toEqual([])

    otherTab.release(publishLockName('seed-busy'))
    expect(await publishLockHolder('seed-busy')).toBe('none')
  }, TEST_TIMEOUT_MS)

  test('onPublishLockHolderChange names the seed when this tab takes or releases its lock', async () => {
    const { locks, otherTab } = fakeLockManager()
    setPublishLockManagerForTests(locks)
    const changed: string[] = []
    const unsubscribe = onPublishLockHolderChange((seedLocalId) => changed.push(seedLocalId))

    await tryHoldPublishLock('seed-taken')
    expect(changed).toEqual(['seed-taken'])
    releasePublishLock('seed-taken')
    expect(changed).toEqual(['seed-taken', 'seed-taken'])

    otherTab.hold(publishLockName('seed-granted'))
    const waited = waitForPublishLock('seed-granted', new AbortController().signal)
    otherTab.release(publishLockName('seed-granted'))
    await waited
    // A lock waited for is reported by the waiter once it keeps it (takeover.ts), not on the grant.
    expect(changed).toEqual(['seed-taken', 'seed-taken'])
    releasePublishLock('seed-granted')
    expect(changed).toEqual(['seed-taken', 'seed-taken', 'seed-granted'])

    unsubscribe()
    await tryHoldPublishLock('seed-after')
    expect(changed).toHaveLength(3)
  }, TEST_TIMEOUT_MS)

  test("restoreFromDb skips a publish another tab runs, or one whose lock this tab holds, and resumes the rest", async () => {
    const { locks, otherTab } = fakeLockManager()
    setPublishLockManagerForTests(locks)
    otherTab.hold(publishLockName('seed-elsewhere'))

    // A final-state snapshot restores without invoking any network actors.
    const row = (seedLocalId: string) => ({
      seedLocalId,
      status: 'in_progress',
      updatedAt: 1,
      persistedSnapshot: JSON.stringify({ status: 'active', value: 'failure', children: {}, context: { item: { seedLocalId } } }),
    })
    // This tab already holds seed-held-here: a run started since restore read its context owns it.
    await tryHoldPublishLock('seed-held-here')
    const rows = [row('seed-elsewhere'), row('seed-here'), row('seed-held-here')]
    BaseDb.isAppDbReady = () => true
    BaseDb.getAppDb = () => ({ select: () => ({ from: () => ({ where: async () => rows }) }) }) as never

    const restored = new Map<string, { stop: () => void }>()
    let done = false
    const machine = setup({ actors: { restoreFromDb } }).createMachine({
      initial: 'restoring',
      states: {
        restoring: {
          invoke: {
            src: 'restoreFromDb',
            input: () => ({ context: { publishProcesses: new Map(), subscriptions: new Map() } }),
          },
          on: {
            PUBLISH_RESUMED: {
              actions: ({ event }) => {
                restored.set(event.seedLocalId as string, event.publishProcess as { stop: () => void })
              },
            },
            RESTORE_FROM_DB_DONE: { target: 'done', actions: () => (done = true) },
          },
        },
        done: {},
      },
    })
    const actor = createActor(machine)
    actor.start()
    await waitUntilOrThrow(() => done, 'restoreFromDb to send RESTORE_FROM_DB_DONE')

    expect([...restored.keys()]).toEqual(['seed-here'])
    expect(isHoldingPublishLock('seed-here')).toBe(true)
    expect(isHoldingPublishLock('seed-elsewhere')).toBe(false)
    restored.forEach((process) => process.stop())
    actor.stop()
  }, TEST_TIMEOUT_MS)

  test('restoreFromDb leaves a publish that runs as an address when this tab has no publish wallet', async () => {
    const { locks } = fakeLockManager()
    setPublishLockManagerForTests(locks)
    const address = '0x00000000000000000000000000000000000000aa'
    const rows = [
      {
        seedLocalId: 'seed-needs-wallet',
        status: 'in_progress',
        updatedAt: 1,
        persistedSnapshot: JSON.stringify({
          status: 'active',
          value: 'failure',
          children: {},
          context: { item: { seedLocalId: 'seed-needs-wallet' }, address },
        }),
      },
    ]
    BaseDb.isAppDbReady = () => true
    BaseDb.getAppDb = () => ({ select: () => ({ from: () => ({ where: async () => rows }) }) }) as never

    const restored = new Map<string, { stop: () => void }>()
    let done = false
    const machine = setup({ actors: { restoreFromDb } }).createMachine({
      initial: 'restoring',
      states: {
        restoring: {
          invoke: {
            src: 'restoreFromDb',
            input: () => ({ context: { publishProcesses: new Map(), subscriptions: new Map() } }),
          },
          on: {
            PUBLISH_RESUMED: {
              actions: ({ event }) => {
                restored.set(event.seedLocalId as string, event.publishProcess as { stop: () => void })
              },
            },
            RESTORE_FROM_DB_DONE: { target: 'done', actions: () => (done = true) },
          },
        },
        done: {},
      },
    })
    const actor = createActor(machine)
    actor.start()
    await waitUntilOrThrow(() => done, 'restoreFromDb to send RESTORE_FROM_DB_DONE')

    expect([...restored.keys()]).toEqual([])
    expect(await publishLockHolder('seed-needs-wallet')).toBe('none')
    actor.stop()
  }, TEST_TIMEOUT_MS)

  test("restoreFromDb doesn't mark interrupted an upload another tab is running", async () => {
    const { locks, otherTab } = fakeLockManager()
    setPublishLockManagerForTests(locks)

    // Mid-upload without its signed data items: this tab can't resume it.
    const uploading = (seedLocalId: string) => ({
      seedLocalId,
      status: 'in_progress',
      updatedAt: 1,
      persistedSnapshot: JSON.stringify({
        status: 'active',
        value: 'uploadingViaBundler',
        children: {},
        context: { item: { seedLocalId } },
      }),
    })
    const interrupted: unknown[] = []
    let rows = [uploading('seed-uploading-elsewhere')]
    const db = {
      select: () => ({
        from: () => ({
          where: () =>
            Object.assign(Promise.resolve(rows), { orderBy: () => ({ limit: async () => rows }) }),
        }),
      }),
      update: () => ({ set: (values: unknown) => ({ where: async () => void interrupted.push(values) }) }),
    }
    BaseDb.isAppDbReady = () => true
    BaseDb.getAppDb = () => db as never

    const restore = async () => {
      let done = false
      const machine = setup({ actors: { restoreFromDb } }).createMachine({
        initial: 'restoring',
        states: {
          restoring: {
            invoke: {
              src: 'restoreFromDb',
              input: () => ({ context: { publishProcesses: new Map(), subscriptions: new Map() } }),
            },
            on: { RESTORE_FROM_DB_DONE: { target: 'done', actions: () => (done = true) } },
          },
          done: {},
        },
      })
      const actor = createActor(machine)
      actor.start()
      await waitUntilOrThrow(() => done, 'restoreFromDb to send RESTORE_FROM_DB_DONE')
      actor.stop()
    }

    otherTab.hold(publishLockName('seed-uploading-elsewhere'))
    await restore()
    expect(interrupted).toEqual([])

    // No tab holds it: the publish is gone, so it's marked interrupted and its lock given back.
    rows = [uploading('seed-abandoned')]
    await restore()
    await waitUntilOrThrow(() => interrupted.length === 1, 'the abandoned publish to be marked interrupted')
    expect(interrupted[0]).toMatchObject({ status: 'interrupted' })
    expect(isHoldingPublishLock('seed-abandoned')).toBe(false)
  }, TEST_TIMEOUT_MS)

  test('createPublish refuses a seed another tab is publishing and releases the lock when done', async () => {
    process.env.SEED_PUBLISH_RESTORE_WAIT_MS = '0'
    process.env.SEED_PUBLISH_RESTORE_POLL_MS = '1'
    setConfigRef({ uploadApiBaseUrl: 'http://127.0.0.1:9', rpcUrl: 'https://example.invalid/rpc' })
    const { locks, otherTab } = fakeLockManager()
    setPublishLockManagerForTests(locks)

    const { PublishManager } = await import('./index')
    await PublishManager.ready()
    const address = '0x00000000000000000000000000000000000000aa'
    const item = (seedLocalId: string) =>
      ({
        seedLocalId,
        modelName: 'Post',
        schemaUid: '0xschema',
        // An item no cache holds: createPublish takes no hold on it.
        getService: () => ({ getSnapshot: () => ({ status: 'stopped' }) }),
      }) as unknown as import('@seedprotocol/sdk').Item<any>

    otherTab.hold(publishLockName('seed-busy'))
    expect(await PublishManager.createPublish(item('seed-busy'), address)).toBeUndefined()
    expect(PublishManager.getService().getSnapshot().context.publishProcesses.has('seed-busy')).toBe(false)

    // Nothing spawned (no address): the lock this call took is given back.
    expect(await PublishManager.createPublish(item('seed-no-address'), ' ')).toBeUndefined()
    expect(isHoldingPublishLock('seed-no-address')).toBe(false)

    const actor = await PublishManager.createPublish(item('seed-mine'), address)
    expect(actor).toBeDefined()
    expect(isHoldingPublishLock('seed-mine')).toBe(true)
    if (actor!.getSnapshot().value === 'checking') actor!.send({ type: 'notOwner' })
    await waitUntilOrThrow(
      () => PublishManager.getService().getSnapshot().context.settledPublishes.has('seed-mine'),
      'publish seed-mine to settle',
    )
    expect(isHoldingPublishLock('seed-mine')).toBe(false)
  }, TEST_TIMEOUT_MS)
})
