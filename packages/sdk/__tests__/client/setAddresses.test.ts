import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { client } from '@/client'
import { BaseDb } from '@/db/Db/BaseDb'
import { setupTestEnvironment, SETUP_HOOK_TIMEOUT_MS } from '../test-utils/client-init'

const A = '0x' + 'a'.repeat(40)
const B = '0x' + 'b'.repeat(40)

/** The next database insert waits for `settle` instead of running. */
function holdNextInsert() {
  let settle!: { resolve: () => void; reject: (error: Error) => void }
  const write = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject }
  })
  vi.spyOn(BaseDb.getAppDb()!, 'insert').mockImplementationOnce(
    () => ({ values: () => ({ onConflictDoUpdate: () => write }) }) as never,
  )
  return settle
}

describe('client.setAddresses', () => {
  beforeAll(async () => {
    await setupTestEnvironment({ testFileUrl: import.meta.url, timeout: SETUP_HOOK_TIMEOUT_MS })
  }, SETUP_HOOK_TIMEOUT_MS)

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('a call that overlaps another settles with its own write', async () => {
    const firstWrite = holdNextInsert()
    const first = client.setAddresses([A])
    const secondWrite = holdNextInsert()
    let secondSettled = false
    const second = client.setAddresses([B]).finally(() => {
      secondSettled = true
    })
    second.catch(() => {})

    firstWrite.resolve()
    await first
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(secondSettled).toBe(false)

    secondWrite.reject(new Error('disk full (test)'))
    await expect(second).rejects.toThrow('disk full (test)')
  })

  it("a call doesn't fail with the error of one it overlaps", async () => {
    const firstWrite = holdNextInsert()
    const first = client.setAddresses([A])
    first.catch(() => {})
    const second = client.setAddresses([B])

    firstWrite.reject(new Error('disk full (test)'))

    await expect(first).rejects.toThrow('disk full (test)')
    await second
    expect(await client.getAddresses()).toEqual({ owned: [B], watched: [] })
  })

  it('rejects when its write takes longer than 10 s', async () => {
    const write = holdNextInsert()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const timedOut = expect(client.setAddresses([A])).rejects.toThrow('timed out after 10000ms')
      await vi.advanceTimersByTimeAsync(10_000)
      await timedOut
    } finally {
      vi.useRealTimers()
      write.resolve()
    }
  })
})
