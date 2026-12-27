import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { BrowserDb } from '@/browser/db/Db'
import { getEmbeddedMigrations } from '@/browser/db/embeddedMigrations'
import { BaseFileManager } from '@/helpers'

describe('BrowserDb.prepareDb on a files folder that does not exist', () => {
  const folder = `first-open-${Math.random().toString(36).slice(2, 10)}`
  let db: BrowserDb | undefined

  const dbFolderEntries = async () => {
    const root = await navigator.storage.getDirectory()
    const files = await root.getDirectoryHandle(folder)
    const names: string[] = []
    for await (const name of (await files.getDirectoryHandle('db')).keys()) names.push(name)
    return names
  }

  beforeAll(async () => {
    const { configurePlatform } = await import('@/platform/configurePlatform')
    const { createPlatformServices } = await import('@/platform/index.browser')
    configurePlatform(createPlatformServices())
    await BaseFileManager.initializeFileSystem()
  })

  afterAll(async () => {
    await db?.close()
    const root = await navigator.storage.getDirectory()
    await root.removeEntry(folder, { recursive: true }).catch(() => {})
  })

  it('opens a migrated OPFS database and writes only database files', async () => {
    const root = await navigator.storage.getDirectory()
    await expect(root.getDirectoryHandle(folder)).rejects.toThrow()

    db = new BrowserDb()
    const appDb = await db.prepareDb(`/${folder}`)

    expect((await db.sqlocalInstance!.getDatabaseInfo()).storageType).toBe('opfs')
    const applied = await appDb!.values<[number]>(sql`SELECT COUNT(*) FROM __drizzle_migrations`)
    expect(Number(applied[0]![0])).toBe(getEmbeddedMigrations().length)

    const entries = await dbFolderEntries()
    expect(entries).toContain('seed.db')
    expect(entries.filter((name) => !name.startsWith('seed.db'))).toEqual([])
  })

  it('keeps its rows and the folder’s other files on the next open', async () => {
    const root = await navigator.storage.getDirectory()
    const dbFolder = await (await root.getDirectoryHandle(folder)).getDirectoryHandle('db')
    await dbFolder.getFileHandle('0000_from_an_older_version.sql', { create: true })
    await db!.getAppDb()!.run(sql`INSERT INTO models (name) VALUES ('KeptModel')`)
    await db!.close()

    const reopened = await db!.prepareDb(`/${folder}`)

    const rows = await reopened!.values<[string]>(sql`SELECT name FROM models WHERE name = 'KeptModel'`)
    expect(rows).toEqual([['KeptModel']])
    expect(await dbFolderEntries()).toContain('0000_from_an_older_version.sql')
  })
})
