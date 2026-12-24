import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'
import { client } from '@/client'
import { CLIENT_ALREADY_STOPPED_WARNING } from '@/client/ClientManager'
import { ClientManagerState } from '@/client/constants'
import { ClientNotInitializedError } from '@/client/errors'
import { BaseDb } from '@/db/Db/BaseDb'
import { setupTestEnvironment, SETUP_HOOK_TIMEOUT_MS } from '../test-utils/client-init'

/**
 * After client.stop(), client methods throw ClientNotInitializedError, and another stop() or
 * unload() warns and does nothing. init() starts the client again.
 */
describe('client after stop()', () => {
  let options: Parameters<typeof client.init>[0]

  beforeAll(async () => {
    const initSpy = vi.spyOn(client, 'init')
    await setupTestEnvironment({ testFileUrl: import.meta.url, timeout: SETUP_HOOK_TIMEOUT_MS })
    options = initSpy.mock.calls[0][0]
    initSpy.mockRestore()
  }, SETUP_HOOK_TIMEOUT_MS)

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('methods throw after stop, a repeat stop warns, and init starts it again', async () => {
    expect(await client.getAddresses()).toBeDefined()
    client.stop()

    await expect(client.getAddresses()).rejects.toThrow(ClientNotInitializedError)
    await expect(client.setAddresses({ owned: [], watched: [] })).rejects.toThrow(ClientNotInitializedError)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(() => client.stop()).not.toThrow()
    expect(() => client.unload()).not.toThrow()
    expect(warn.mock.calls.filter(([message]) => message === CLIENT_ALREADY_STOPPED_WARNING)).toHaveLength(2)
    warn.mockRestore()

    await client.init(options)
    expect(client.isInitialized()).toBe(true)
    expect(await client.getAddresses()).toBeDefined()
  }, 60000)

  it('onReady registered after stop waits for the next init', async () => {
    await client.stop()
    const ready = vi.fn(() => client.isInitialized())
    const cancelled = vi.fn()
    client.onReady(ready)
    client.onReady(cancelled)()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(ready).not.toHaveBeenCalled()

    await client.init(options)
    await vi.waitFor(() => expect(ready).toHaveBeenCalledTimes(1))
    expect(ready).toHaveReturnedWith(true)
    expect(cancelled).not.toHaveBeenCalled()
  }, 60000)

  it('an init that passes its deadline fails for good, and the next one runs', async () => {
    await client.stop()
    const prepareDb = vi.spyOn(BaseDb, 'prepareDb').mockImplementation(() => new Promise(() => {}))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const timedOut = expect(client.init(options)).rejects.toThrow(/time/i)
      await vi.advanceTimersByTimeAsync(120_000)
      await timedOut
    } finally {
      vi.useRealTimers()
      prepareDb.mockRestore()
    }
    expect(client.getService().getSnapshot().value).toBe(ClientManagerState.INIT_FAILED)

    await client.init(options)
    expect(client.isInitialized()).toBe(true)
  }, 60000)

  it('a stop on a running client does not warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    client.stop()
    expect(warn.mock.calls.filter(([message]) => message === CLIENT_ALREADY_STOPPED_WARNING)).toHaveLength(0)
    warn.mockRestore()
    await client.init(options)
  }, 60000)
})
