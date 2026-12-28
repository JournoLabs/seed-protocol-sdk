// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fakeLockManager } from '../../../test-utils/fakeLockManager'

/**
 * What a host sends PublishManager before this process has restored its saved publishes, on a real
 * database. Each "process" is a fresh module graph over the same files.
 */

const PUBLISHER = '0x00000000000000000000000000000000000000aB'
const WAIT = { timeout: 10_000, interval: 5 }

let project: string
let originalCwd: string
let current:
  | {
      sdk: typeof import('@seedprotocol/sdk')
      PublishManager: typeof import('./index').PublishManager
    }
  | undefined

/** One process of the host: its own modules and locks. The database opens with `openDb`. */
async function startProcess() {
  vi.resetModules()
  const sdk = await import('@seedprotocol/sdk')
  const { PublishManager } = await import('./index')
  const { setConfigRef } = await import('~/config')
  const { setPublishLockManagerForTests, publishLockHolder, publishLockName } = await import('./publishLocks')
  const { setPublishWallet, clearPublishWallet } = await import('~/helpers/publishWalletRegistry')
  setConfigRef({ uploadApiBaseUrl: 'http://127.0.0.1:9', rpcUrl: 'http://127.0.0.1:9/rpc' })

  const fake = fakeLockManager()
  /** Locks whose request waits until `open` is called, as a slow lock manager would. */
  const slowLocks = new Map<string, { asked: () => void; opened: Promise<void> }>()
  setPublishLockManagerForTests({
    query: fake.locks.query,
    request: (async (name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) => {
      const slow = slowLocks.get(name)
      if (slow) {
        slow.asked()
        await slow.opened
      }
      return fake.locks.request(name, options, callback)
    }) as LockManager['request'],
  })
  const slowLock = (seedLocalId: string) => {
    let open = () => {}
    let asked = () => {}
    const waiting = new Promise<void>((resolve) => (asked = resolve))
    const opened = new Promise<void>((resolve) => (open = resolve))
    slowLocks.set(publishLockName(seedLocalId), { asked, opened })
    return { open, waiting }
  }

  const openDb = () => sdk.client.init({ config: { filesDir: path.join(project, '.seed') }, addresses: [] } as never)
  const table = sdk.publishProcesses
  const db = () => sdk.BaseDb.getAppDb()!
  const save = async (seedLocalId: string, updatedAt = 1, address?: string) => {
    await db().insert(table).values({
      seedLocalId,
      modelName: 'Post',
      status: 'in_progress',
      startedAt: 1,
      createdAt: 1,
      updatedAt,
      persistedSnapshot: JSON.stringify({
        status: 'active',
        value: 'attestationFailureRecoverable',
        historyValue: {},
        children: {},
        context: { item: { seedLocalId, modelName: 'Post' }, publishRunId: `run-${seedLocalId}`, address },
      }),
    })
  }
  const status = async (seedLocalId: string) =>
    ((await db().select().from(table)) as Array<{ seedLocalId: string; status: string }>).find(
      (row) => row.seedLocalId === seedLocalId,
    )?.status
  const runs = (seedLocalId: string) =>
    PublishManager.getService().getSnapshot().context.publishProcesses.has(seedLocalId)
  const useWallet = () =>
    setPublishWallet({
      signer: { address: PUBLISHER },
      txSender: { address: PUBLISHER },
      publisherAddress: PUBLISHER,
    } as never)
  current = { sdk, PublishManager }
  return { sdk, PublishManager, openDb, save, status, runs, slowLock, publishLockHolder, useWallet, clearPublishWallet }
}

/** Saves the rows in a process that then ends. */
async function savedByAnEarlierProcess(...rows: Array<[seedLocalId: string, updatedAt?: number, address?: string]>) {
  const first = await startProcess()
  await first.openDb()
  for (const row of rows) await first.save(...row)
  await first.sdk.client.stop()
}

/** An item no cache holds: createPublish takes no hold on it. */
const stubItem = (seedLocalId: string) =>
  ({
    seedLocalId,
    modelName: 'Post',
    schemaUid: '0xschema',
    getService: () => ({ getSnapshot: () => ({ status: 'stopped' }) }),
  }) as never

beforeEach(() => {
  originalCwd = process.cwd()
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'seed-stop-during-restore-')))
  process.chdir(project)
  vi.stubEnv('SEED_PUBLISH_RESTORE_POLL_MS', '5')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  current?.PublishManager.stopAll()
  if (current?.sdk.client.isInitialized()) await current.sdk.client.stop()
  current = undefined
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.chdir(originalCwd)
  fs.rmSync(project, { recursive: true, force: true })
})

describe('stopPublish before restore has ended', () => {
  it('sent while restore reads the rows, keeps the publish from being restored', async () => {
    await savedByAnEarlierProcess(['stopped'], ['other'])
    const p = await startProcess()
    await p.openDb()
    const ready = p.PublishManager.ready()
    expect(p.PublishManager.getService().getSnapshot().value).toBe('restoreFromDb')
    p.PublishManager.stopPublish('stopped')
    await ready

    expect(p.runs('stopped')).toBe(false)
    expect(p.runs('other')).toBe(true)
    await vi.waitFor(async () => expect(await p.status('stopped')).toBe('interrupted'), WAIT)
    expect(await p.status('other')).toBe('in_progress')
    await vi.waitFor(async () => expect(await p.publishLockHolder('stopped')).toBe('none'), WAIT)
  }, 60_000)

  it('sent before the database is there, is applied once it is', async () => {
    await savedByAnEarlierProcess(['stopped'])
    const p = await startProcess()
    const ready = p.PublishManager.ready()
    p.PublishManager.stopPublish('stopped')
    await p.openDb()
    await ready

    expect(p.runs('stopped')).toBe(false)
    expect(await p.status('stopped')).toBe('interrupted')
  }, 60_000)

  it('sent before the manager starts, keeps a later start from restoring the publish', async () => {
    await savedByAnEarlierProcess(['stopped'])
    const p = await startProcess()
    p.PublishManager.stopPublish('stopped')
    await p.openDb()
    await p.PublishManager.ready()

    expect(p.runs('stopped')).toBe(false)
    expect(await p.status('stopped')).toBe('interrupted')
  }, 60_000)

  it('sent in a process that never starts the manager, marks the row before client.stop() ends', async () => {
    await savedByAnEarlierProcess(['stopped'])
    const p = await startProcess()
    await p.openDb()
    p.PublishManager.stopPublish('stopped')
    await p.sdk.client.stop()

    const next = await startProcess()
    await next.openDb()
    expect(await next.status('stopped')).toBe('interrupted')
  }, 60_000)

  // Batch 20 item 13
  it('sent before the database in a process that never starts the manager, marks the row once it is there', async () => {
    await savedByAnEarlierProcess(['stopped'], ['other'])
    const p = await startProcess()
    p.PublishManager.stopPublish('stopped')
    await p.openDb()

    await vi.waitFor(async () => expect(await p.status('stopped')).toBe('interrupted'), WAIT)
    expect(await p.status('other')).toBe('in_progress')
  }, 60_000)

  it('sent before the database in such a process, marks the row before client.stop() ends', async () => {
    await savedByAnEarlierProcess(['stopped'])
    // No poll sees the database before the client stops.
    vi.stubEnv('SEED_PUBLISH_RESTORE_POLL_MS', '600000')
    const p = await startProcess()
    p.PublishManager.stopPublish('stopped')
    await p.openDb()
    await p.sdk.client.stop()

    const next = await startProcess()
    await next.openDb()
    expect(await next.status('stopped')).toBe('interrupted')
  }, 60_000)

  it('sent before the database, outlives a client.stop() that comes before it too', async () => {
    await savedByAnEarlierProcess(['stopped'])
    const p = await startProcess()
    p.PublishManager.stopPublish('stopped')
    await p.sdk.client.stop()
    await p.openDb()
    await vi.waitFor(async () => expect(await p.status('stopped')).toBe('interrupted'), WAIT)
  }, 60_000)

  it('sent before the database, leaves the lock with a Publish sent after it', async () => {
    await savedByAnEarlierProcess(['seed'])
    const p = await startProcess()
    p.PublishManager.stopPublish('seed')
    const published = p.PublishManager.createPublish(stubItem('seed'), PUBLISHER)
    await vi.waitFor(async () => expect(await p.publishLockHolder('seed')).toBe('here'), WAIT)
    await p.openDb()
    await vi.waitFor(async () => expect(await p.status('seed')).toBe('interrupted'), WAIT)
    // The release, when there was one, came right after the row was written.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await p.publishLockHolder('seed')).toBe('here')
    await p.PublishManager.ready()
    expect(await published).toBeDefined()
  }, 60_000)

  it('sent once the manager is active and still waits for the database, is applied by the late restore', async () => {
    await savedByAnEarlierProcess(['stopped'], ['other'])
    vi.stubEnv('SEED_PUBLISH_RESTORE_WAIT_MS', '0')
    const p = await startProcess()
    await p.PublishManager.ready()
    expect(p.PublishManager.getRestoreStatus().outcome).toBe('dbNotReady')
    p.PublishManager.stopPublish('stopped')
    await p.openDb()
    await vi.waitFor(() => expect(p.PublishManager.getRestoreStatus().outcome).toBe('restored'), WAIT)

    expect(p.runs('stopped')).toBe(false)
    expect(p.runs('other')).toBe(true)
    expect(await p.status('stopped')).toBe('interrupted')
  }, 60_000)

  it('ends a run restore has already started, and one whose lock restore is asking for', async () => {
    // Restore goes through the rows newest first.
    await savedByAnEarlierProcess(['started', 3], ['asking', 2], ['other', 1])
    const p = await startProcess()
    await p.openDb()
    const slow = p.slowLock('asking')
    const ready = p.PublishManager.ready()
    await slow.waiting
    expect(p.PublishManager.getService().getSnapshot().value).toBe('restoreFromDb')
    p.PublishManager.stopPublish('started')
    p.PublishManager.stopPublish('asking')
    await vi.waitFor(async () => expect(await p.status('asking')).toBe('interrupted'), WAIT)
    slow.open()
    await ready

    for (const seedLocalId of ['started', 'asking']) {
      expect(p.runs(seedLocalId), seedLocalId).toBe(false)
      expect(await p.status(seedLocalId), seedLocalId).toBe('interrupted')
      await vi.waitFor(async () => expect(await p.publishLockHolder(seedLocalId), seedLocalId).toBe('none'), WAIT)
    }
    expect(p.runs('other')).toBe(true)
  }, 60_000)

  it('keeps its order with a Publish of the same seed', async () => {
    await savedByAnEarlierProcess(['stop-then-publish'])
    const p = await startProcess()
    await p.openDb()
    const ready = p.PublishManager.ready()
    const publishedFirst = p.PublishManager.createPublish(stubItem('publish-then-stop'), PUBLISHER)
    p.PublishManager.stopPublish('publish-then-stop')
    p.PublishManager.stopPublish('stop-then-publish')
    const publishedLast = p.PublishManager.createPublish(stubItem('stop-then-publish'), PUBLISHER)
    await ready

    expect(await publishedFirst).toBeUndefined()
    expect(p.runs('publish-then-stop')).toBe(false)
    expect(await p.publishLockHolder('publish-then-stop')).toBe('none')
    expect(await publishedLast).toBeDefined()
    expect(await p.publishLockHolder('stop-then-publish')).toBe('here')
  }, 60_000)

  it('ends a Publish sent before the manager starts, and not one sent after the stop', async () => {
    const p = await startProcess()
    await p.openDb()
    const first = p.PublishManager.createPublish(stubItem('seed'), PUBLISHER)
    // The first Publish is with the manager by now, waiting for it to start.
    await new Promise((resolve) => setTimeout(resolve, 50))
    p.PublishManager.stopPublish('seed')
    const second = p.PublishManager.createPublish(stubItem('seed'), PUBLISHER)
    await new Promise((resolve) => setTimeout(resolve, 50))
    await p.PublishManager.ready()

    expect(await first).toBeUndefined()
    expect(await second).toBeDefined()
    expect(await p.publishLockHolder('seed')).toBe('here')
  }, 60_000)
})

describe('stopAll before restore has ended', () => {
  it('leaves the rows in progress and unrun until the wallet changes to theirs', async () => {
    await savedByAnEarlierProcess(['seed', 1, PUBLISHER])
    const p = await startProcess()
    await p.openDb()
    await p.useWallet()
    const ready = p.PublishManager.ready()
    p.PublishManager.stopAll()
    await ready

    expect(p.runs('seed')).toBe(false)
    expect(await p.status('seed')).toBe('in_progress')
    expect(await p.publishLockHolder('seed')).toBe('none')

    await p.clearPublishWallet()
    await p.useWallet()
    await vi.waitFor(() => expect(p.runs('seed')).toBe(true), WAIT)
  }, 60_000)

  it('ends the runs restore has started and restores no more', async () => {
    await savedByAnEarlierProcess(['started', 3], ['asking', 2], ['unread', 1])
    const p = await startProcess()
    await p.openDb()
    const slow = p.slowLock('asking')
    const ready = p.PublishManager.ready()
    await slow.waiting
    p.PublishManager.stopAll()
    slow.open()
    await ready

    for (const seedLocalId of ['started', 'asking', 'unread']) {
      expect(p.runs(seedLocalId), seedLocalId).toBe(false)
      expect(await p.status(seedLocalId), seedLocalId).toBe('in_progress')
      await vi.waitFor(async () => expect(await p.publishLockHolder(seedLocalId), seedLocalId).toBe('none'), WAIT)
    }
  }, 60_000)

  it('restores with a wallet registered after it, as after a reload', async () => {
    await savedByAnEarlierProcess(['seed', 1, PUBLISHER])
    const p = await startProcess()
    const ready = p.PublishManager.ready()
    p.PublishManager.stopAll()
    const wallet = p.useWallet()
    await p.openDb()
    await wallet
    await ready
    await vi.waitFor(() => expect(p.runs('seed')).toBe(true), WAIT)
  }, 60_000)
})

describe('events for a publish restore brings back', () => {
  it('giveUpPublish sent during restore ends it as failed', async () => {
    await savedByAnEarlierProcess(['seed'])
    const p = await startProcess()
    await p.openDb()
    const ready = p.PublishManager.ready()
    p.PublishManager.giveUpPublish('seed')
    await ready
    await vi.waitFor(async () => expect(await p.status('seed')).toBe('failed'), WAIT)
  }, 60_000)

  it('retryAttestations sent during restore retries it', async () => {
    await savedByAnEarlierProcess(['seed'])
    const p = await startProcess()
    await p.openDb()
    const ready = p.PublishManager.ready()
    p.PublishManager.retryAttestations('seed')
    await ready
    expect(p.PublishManager.query('seed')?.value).not.toBe('attestationFailureRecoverable')
  }, 60_000)
})
