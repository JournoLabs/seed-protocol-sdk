import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { client } from '@/client'
import { beforeDbClose } from '@/client/beforeDbClose'
import { BaseDb } from '@/db/Db/BaseDb'
import { appState } from '@/seedSchema'
import { eq } from 'drizzle-orm'
import { setupTestEnvironment, SETUP_HOOK_TIMEOUT_MS } from '../test-utils/client-init'

/** Packages built on the SDK finish their own writes in a beforeDbClose hook. */
describe('client.stop() and beforeDbClose hooks', () => {
  let options: Parameters<typeof client.init>[0]
  const removers: Array<() => void> = []
  const register = (hook: () => Promise<void>) => {
    const remove = beforeDbClose(hook)
    removers.push(remove)
    return remove
  }

  beforeAll(async () => {
    const initSpy = vi.spyOn(client, 'init')
    await setupTestEnvironment({ testFileUrl: import.meta.url, timeout: SETUP_HOOK_TIMEOUT_MS })
    options = initSpy.mock.calls[0][0]
    initSpy.mockRestore()
  }, SETUP_HOOK_TIMEOUT_MS)

  afterEach(async () => {
    for (const remove of removers.splice(0)) remove()
    if (!client.isInitialized()) await client.init(options)
  }, 60000)

  it('keeps the database open until a hook has written, though another hook fails', async () => {
    const key = 'beforeDbCloseTest'
    register(async () => {
      throw new Error('hook failed (test)')
    })
    register(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
      await BaseDb.getAppDb()!.insert(appState).values({ key, value: 'written' })
    })

    await client.stop()
    expect(BaseDb.isAppDbReady()).toBe(false)

    await client.init(options)
    const rows = await BaseDb.getAppDb()!.select().from(appState).where(eq(appState.key, key))
    expect(rows.map((row: { value: unknown }) => row.value)).toEqual(['written'])
  }, 60000)

  it('does not call a removed hook', async () => {
    const hook = vi.fn(async () => {})
    register(hook)()
    await client.stop()
    expect(hook).not.toHaveBeenCalled()
  }, 60000)
})
