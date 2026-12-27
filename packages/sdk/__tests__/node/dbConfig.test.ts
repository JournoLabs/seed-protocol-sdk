// @vitest-environment node
/**
 * config.dbConfig decides where the Node database and its migrations live. client.init used to drop
 * it (dbInit called prepareDb without it), and a custom outDir got no migration files.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createActor, fromPromise, waitFor } from 'xstate'
import { NodeDb, resolveDbUrl } from '@/node/db/Db'
import { BaseDb } from '@/db/Db/BaseDb'
import { clientManagerMachine } from '@/client/clientManagerMachine'
import { ClientManagerState } from '@/client/constants'
import { WAIT_TIMEOUT_MS } from '../test-utils/timeouts'

describe('config.dbConfig', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('NodeDb.prepareDb puts the database at dbUrl and migrations in outDir', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-dbconfig-'))
    const filesDir = path.join(root, '.seed')
    const dbFile = path.join(root, 'elsewhere', 'app.db')
    const outDir = path.join(root, 'migrations')
    fs.mkdirSync(path.dirname(dbFile), { recursive: true })

    await new NodeDb().prepareDb(filesDir, { dbUrl: dbFile, outDir })

    expect(fs.existsSync(dbFile)).toBe(true)
    expect(fs.existsSync(path.join(outDir, 'meta', '_journal.json'))).toBe(true)
    expect(fs.existsSync(path.join(filesDir, 'db', 'seed.db'))).toBe(false)
  })

  it('opens the same file for a relative path, an absolute path and a file: URL', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-dbconfig-forms-'))
    const filesDir = path.join(root, '.seed')
    const absolute = path.join(root, 'forms', 'app.db')
    const forms = [absolute, path.relative(process.cwd(), absolute), `file:${absolute}`, `file://${absolute}`]

    for (const dbUrl of forms) {
      fs.rmSync(path.dirname(absolute), { recursive: true, force: true })
      const db = new NodeDb()
      await db.prepareDb(filesDir, { dbUrl })
      expect(fs.existsSync(absolute), dbUrl).toBe(true)
      await db.close()
    }
  })

  // Resolved as paths, each of these made a local file or folder under the working directory.
  it.each([':memory:', 'libsql://db.example.com', 'https://db.example.com', 'wss://db.example.com'])(
    'refuses dbUrl %s before writing anything',
    async (dbUrl) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-dbconfig-refused-'))
      vi.spyOn(process, 'cwd').mockReturnValue(root)
      const db = new NodeDb()
      await expect(db.prepareDb(path.join(root, '.seed'), { dbUrl }).finally(() => db.close())).rejects.toThrow(
        /dbUrl.*file path or a file: URL/,
      )
      expect(fs.readdirSync(root)).toEqual([])
    },
  )

  it.each(['C:\\seed\\app.db', 'C:/seed/app.db', 'C://seed/app.db', 'notes:2026.db'])('takes %s as a path', (dbUrl) => {
    expect(resolveDbUrl('/tmp/.seed', { dbUrl })).toBe(`file:${path.resolve(dbUrl)}`)
  })

  it('client init passes dbConfig to prepareDb', async () => {
    const dbConfig = { dbUrl: '/tmp/seed-dbconfig-test.db', outDir: '/tmp/seed-dbconfig-migrations' }
    const prepareDb = vi.spyOn(BaseDb, 'prepareDb').mockResolvedValue(undefined)
    vi.spyOn(BaseDb, 'getAppDb').mockReturnValue({} as ReturnType<typeof BaseDb.getAppDb>)

    const succeed = () => fromPromise(async () => ({}))
    const actor = createActor(
      clientManagerMachine.provide({
        actors: {
          platformClassesInit: fromPromise(async () => ({ filesDir: '.seed', dbConfig })),
          fileSystemInit: succeed(),
          saveConfig: succeed(),
          processSchemaFiles: succeed(),
          addModelsToDb: succeed(),
        },
      }),
      {
        input: {
          isInitialized: false,
          syncFromEasOnAddressChange: false,
        },
      },
    )
    actor.start()
    actor.send({ type: 'init', options: { config: {}, addresses: [] } })
    const snapshot = await waitFor(
      actor,
      (s) => s.value === ClientManagerState.IDLE || s.value === ClientManagerState.INIT_FAILED,
      { timeout: WAIT_TIMEOUT_MS },
    )
    actor.stop()

    expect(snapshot.context.initError).toBeUndefined()
    expect(prepareDb).toHaveBeenCalledWith('.seed', dbConfig)
  })
})
