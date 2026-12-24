import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest'
import { BaseDb } from '@/db/Db/BaseDb'
import { NodeDb } from '@/node/db/Db'
import { models } from '@/seedSchema'
import { eq } from 'drizzle-orm'
import { firstValueFrom, take, timeout } from 'rxjs'
import { setupTestEnvironment, SETUP_HOOK_TIMEOUT_MS } from '../test-utils/client-init'
import { cleanupTestSchemaData } from '../test-utils/cleanupTestDb'
import { waitUntilOrThrow } from '../test-utils/waitUntil'

/** NodeDb.liveQuery's poll interval; the tests advance a fake interval clock by it. */
const POLL_MS = 1000

// Node-only: BaseDb.liveQuery in Node is NodeDb's polling stub (re-runs a Drizzle query builder every second
// and emits when the rows change; SQL tag functions are rejected). The browser's reactive liveQuery is covered
// by browser/db/Db.test.ts, and Schema/Model only wire up liveQuery subscriptions in the browser, so they're
// covered by the browser Model/Item tests. This file is excluded from the browser project (`db/**`).
describe('LiveQuery (Node polling implementation)', () => {
  beforeAll(async () => {
    await setupTestEnvironment({
      testFileUrl: import.meta.url,
    })
  }, SETUP_HOOK_TIMEOUT_MS)

  afterEach(async () => {
    vi.useRealTimers()
    await cleanupTestSchemaData()
  })

  it('should return an Observable from liveQuery', () => {
    const db = BaseDb.getAppDb()
    const observable = BaseDb.liveQuery(db.select().from(models))

    expect(observable).toBeDefined()
    expect(typeof observable.subscribe).toBe('function')
  })

  it('should emit initial results immediately', async () => {
    const db = BaseDb.getAppDb()
    const [model] = await db.insert(models).values({ name: 'TestModel' }).returning()

    const observable = BaseDb.liveQuery<typeof models.$inferSelect>(
      db.select().from(models).where(eq(models.id, model.id!)),
    )
    const result = await firstValueFrom(observable.pipe(take(1), timeout({ first: 500 })))

    expect(Array.isArray(result)).toBe(true)
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('TestModel')
  })

  it('should emit new results on the same subscription when data changes', async () => {
    const db = BaseDb.getAppDb()
    const [model] = await db.insert(models).values({ name: 'InitialModel' }).returning()

    const observable = BaseDb.liveQuery<typeof models.$inferSelect>(
      db.select().from(models).where(eq(models.id, model.id!)),
    )

    const emissions: string[] = []
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const subscription = observable.subscribe((rows) => emissions.push(rows[0]?.name ?? '<none>'))
    try {
      await waitUntilOrThrow(() => emissions.length === 1, 'the initial emission')
      await db.update(models).set({ name: 'UpdatedModel' }).where(eq(models.id, model.id!))

      vi.advanceTimersByTime(POLL_MS)
      await waitUntilOrThrow(() => emissions.length === 2, 'an emission after the next poll')
      expect(emissions).toEqual(['InitialModel', 'UpdatedModel'])
    } finally {
      subscription.unsubscribe()
    }
  })

  it('should not re-emit when the rows are unchanged', async () => {
    const db = BaseDb.getAppDb()
    const [model] = await db.insert(models).values({ name: 'StableModel' }).returning()

    // Counts finished runs of the query, so the test knows when a poll's result has been handled
    const query = db.select().from(models).where(eq(models.id, model.id!))
    let runs = 0
    const countedQuery = {
      then: (resolve: (rows: unknown) => void, reject: (error: unknown) => void) =>
        query.then((rows: unknown) => {
          resolve(rows)
          runs++
        }, reject),
    }

    let emissionCount = 0
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const subscription = BaseDb.liveQuery(countedQuery).subscribe(() => {
      emissionCount++
    })
    try {
      await waitUntilOrThrow(() => runs >= 1 && emissionCount >= 1, 'the initial emission')
      for (const run of [2, 3]) {
        vi.advanceTimersByTime(POLL_MS)
        await waitUntilOrThrow(() => runs >= run, `query run ${run}`)
      }
      // The observable handles a finished run in microtasks: let them pass
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(emissionCount).toBe(1)
    } finally {
      subscription.unsubscribe()
    }
  })

  it('should reject SQL tag function queries (not supported by the Node stub)', () => {
    expect(() =>
      BaseDb.liveQuery((sql: any) => sql`SELECT * FROM models`),
    ).toThrow('SQL tag functions are not supported in node liveQuery')
  })

  it('should throw if the database has not been prepared', () => {
    const unpreparedDb = new NodeDb()
    expect(() => unpreparedDb.liveQuery(BaseDb.getAppDb().select().from(models))).toThrow(
      'Database not initialized',
    )
  })
})
