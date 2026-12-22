import { afterEach, describe, expect, it, vi } from 'vitest'
import { createActor } from 'xstate'

const read = vi.hoisted(() => ({ reject: undefined as ((error: Error) => void) | undefined }))
vi.mock('@/db/read/currentPropertyRow', () => ({
  currentPropertyRow: () =>
    new Promise((_resolve, reject) => {
      read.reject = reject
    }),
}))

import { hydrateFromDb } from '@/ItemProperty/service/actors/hydrateFromDb'

/** client.stop() stops the property actors, then closes the database under any read in flight. */
describe('a property reload in flight when the client stops', () => {
  const unhandled: unknown[] = []
  const onUnhandled = (error: unknown) => unhandled.push(error)

  afterEach(() => {
    process.off('unhandledRejection', onUnhandled)
  })

  it('leaves no unhandled rejection when its read fails', async () => {
    process.on('unhandledRejection', onUnhandled)
    const actor = createActor(hydrateFromDb, {
      input: { context: { propertyName: 'title', seedLocalId: 'seed', modelName: 'Post' } } as never,
    })
    actor.start()
    await vi.waitFor(() => expect(read.reject).toBeDefined())

    actor.stop()
    read.reject!(new Error('CLIENT_CLOSED: The client is closed'))
    // Node reports an unhandled rejection once the microtask queue has drained.
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(unhandled).toEqual([])
  })
})
