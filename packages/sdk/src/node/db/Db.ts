import { BaseDb } from '@/db/Db/BaseDb'
import type { IDb } from '@/interfaces/IDb'
import path from 'path'
import { fileURLToPath } from 'node:url'
import debug from 'debug'
import { appState } from '@/seedSchema'
import fs from 'fs'
import { createClient } from '@libsql/client'
import { createSingleConnectionTransactions } from './singleConnectionTransactions'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import * as schema from '@/seedSchema'
import { Observable, Subject, interval, switchMap, distinctUntilChanged, startWith, takeUntil } from 'rxjs'
import { ENTITY_CHANGES_PRUNE_EVERY_MS, pruneEntityChanges } from '@/db/entityChangesPrune'
import { recreateBackupPath, recreateIfOlderThanMinimumUpgradeVersion } from '@/db/minimumUpgradeVersion'
import type { DbConfig } from '@/types'

const logger = debug('seedSdk:node:db:Db')

const resolveOutDir = (filesDir: string, config?: DbConfig): string =>
  config?.outDir || path.join(filesDir, 'db')

/**
 * The libsql `file:` URL of the database: `dbUrl` when it is one, else the file at `dbUrl` or, by
 * default, `seed.db` in `outDir`. Throws for `:memory:` and for a URL with another scheme, which
 * would otherwise name a local file. A single letter before the colon is a Windows drive.
 */
export function resolveDbUrl(filesDir: string, config?: DbConfig): string {
  const dbUrl = config?.dbUrl
  if (!dbUrl) return `file:${path.resolve(resolveOutDir(filesDir, config), 'seed.db')}`
  if (dbUrl.startsWith('file:')) return dbUrl
  if (dbUrl.startsWith(':memory:') || /^[a-z][a-z0-9+.-]+:\/\//i.test(dbUrl)) {
    // Not the value itself: a remote URL can carry a token.
    const kind = dbUrl.startsWith(':memory:') ? ':memory:' : `${dbUrl.slice(0, dbUrl.indexOf(':'))}://`
    throw new Error(`dbConfig.dbUrl must be a file path or a file: URL; ${kind} databases are not supported`)
  }
  return `file:${path.resolve(dbUrl)}`
}

/**
 * The installed @seedprotocol/sdk's dist directory, resolved from this module rather than the
 * working directory (hoisted monorepos, packaged Electron apps and scripts run from elsewhere all
 * differ). The working directory when the package can't be resolved.
 */
function installedSdkDistDir(): string {
  try {
    const { createRequire } = process.getBuiltinModule('node:module')
    const pkgJson = createRequire(import.meta.url).resolve('@seedprotocol/sdk/package.json')
    return path.join(path.dirname(pkgJson), 'dist')
  } catch {
    return process.cwd()
  }
}

/**
 * Locate prebuilt drizzle migration SQL shipped with the SDK
 * (same files the browser embeds via drizzleFiles.ts).
 */
export function resolveSdkDrizzleMigrationsDir(sdkRootDir?: string): string {
  const root = sdkRootDir || installedSdkDistDir()

  // Look next to this module first, so the SDK always runs its own migrations
  // whatever the working directory (monorepos, packaged Electron apps, scripts
  // run from elsewhere). Rollup bundles this file into a chunk directly under
  // dist/, next to the copied dist/db/drizzle.
  const moduleDir = path.dirname(fileURLToPath(import.meta.url))

  const candidates = [
    path.join(moduleDir, 'db', 'drizzle'), // bundled: dist/<chunk>.js -> dist/db/drizzle
    path.join(moduleDir, '..', '..', 'db', 'drizzle'), // source: src/node/db -> src/db/drizzle
    path.join(moduleDir, '..', 'db', 'drizzle'), // dist layout variants
    path.join(moduleDir, '..', '..', '..', 'src', 'db', 'drizzle'), // dist/node -> src
    path.join(root, 'db', 'drizzle'), // production: sdkRoot is dist/
    path.join(root, 'dist', 'db', 'drizzle'), // sdk package root with built dist
    path.join(root, 'src', 'db', 'drizzle'), // monorepo / sdk-dev
    path.join(root, 'packages', 'sdk', 'src', 'db', 'drizzle'), // monorepo root as cwd
    path.join(root, 'packages', 'sdk', 'dist', 'db', 'drizzle'),
  ]

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'meta', '_journal.json'))) {
      return candidate
    }
  }

  throw new Error(
    `Could not find SDK drizzle migrations (meta/_journal.json). Searched under: ${candidates.join(', ')}`,
  )
}

function copyDirRecursive(sourceDir: string, targetDir: string) {
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true })
  }
  for (const entry of fs.readdirSync(sourceDir)) {
    const sourcePath = path.join(sourceDir, entry)
    const targetPath = path.join(targetDir, entry)
    const stats = fs.statSync(sourcePath)
    if (stats.isDirectory()) {
      copyDirRecursive(sourcePath, targetPath)
    } else {
      fs.copyFileSync(sourcePath, targetPath)
    }
  }
}

/** The file a local libsql `file:` URL opens; undefined for `file::memory:`. */
const localDbFilePath = (dbUrl: string): string | undefined => {
  const filePath = dbUrl.slice('file:'.length).split('?')[0]
  if (!filePath || filePath === ':memory:') return undefined
  return filePath.startsWith('//') ? filePath.replace(/^\/\/(localhost)?/, '') : filePath
}

export class NodeDb implements IDb {
  db: any
  private client: ReturnType<typeof createClient> | undefined
  /** Bumped by close(), so a prepareDb that was running closes what it opened instead of keeping it. */
  private openGeneration = 0
  /** Emits when the database closes: open live queries complete instead of polling a closed client. */
  private closed$ = new Subject<void>()
  /** Prunes entity_changes while the database is open; Node runs no change feed to do it (ADR 0020). */
  private pruneTimer: ReturnType<typeof setInterval> | undefined

  getAppDb() {
    return this.db
  }

  isAppDbReady() {
    return !!this.db
  }

  transactions: ReturnType<typeof createSingleConnectionTransactions> | undefined

  async transaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    if (!this.db || !this.transactions) throw new Error('Database not prepared')
    return this.transactions.transaction(fn)
  }

  /**
   * Copy prebuilt SQL migrations into the app db directory (overwrite to stay current).
   */
  copyDrizzleFiles(filesDir: string, migrationsSourceDir?: string, config?: DbConfig): string {
    const outDir = resolveOutDir(filesDir, config)
    const source = migrationsSourceDir || resolveSdkDrizzleMigrationsDir()
    logger('[Db.copyDrizzleFiles] copying from %s to %s', source, outDir)
    copyDirRecursive(source, outDir)
    return outDir
  }

  async prepareDb(filesDir: string, config?: DbConfig) {
    const resolvedFilesDir = path.resolve(filesDir)
    const dbUrl = resolveDbUrl(resolvedFilesDir, config)

    if (!fs.existsSync(resolvedFilesDir)) {
      fs.mkdirSync(resolvedFilesDir, { recursive: true })
    }

    const outDir = resolveOutDir(resolvedFilesDir, config)

    if (!fs.existsSync(outDir)) {
      fs.mkdirSync(outDir, { recursive: true })
    }

    // Install SDK migration SQL next to the DB (same source of truth as browser)
    this.copyDrizzleFiles(resolvedFilesDir, undefined, config)

    // libsql won't create the database's folder ("Unable to open connection … 14").
    const dbFilePath = localDbFilePath(dbUrl)
    if (dbFilePath) {
      fs.mkdirSync(path.dirname(dbFilePath), { recursive: true })
    }

    const generation = this.openGeneration
    this.closeOpenDb()
    const client = createClient({ url: dbUrl })
    this.client = client
    // One connection for everything, transactions included (see singleConnectionTransactions)
    this.transactions = createSingleConnectionTransactions(client, schema)
    // Readers in other processes (a CLI on the same file) don't block a commit in WAL
    if (dbFilePath) await client.execute('PRAGMA journal_mode = WAL')
    const db = drizzle(client, { schema })

    await recreateIfOlderThanMinimumUpgradeVersion(db, {
      backupPath: dbFilePath ? recreateBackupPath(dbFilePath) : undefined,
    })
    logger('[Db.prepareDb] running migrations from %s', outDir)
    await migrate(db, { migrationsFolder: outDir })
    if (generation !== this.openGeneration) {
      if (this.client === client) this.closeOpenDb()
      else client.close()
      throw new Error('The database was closed while it was being opened')
    }

    this.db = db
    this.startPruningEntityChanges(db)

    return this.db
  }

  /** Prunes entity_changes now and every ENTITY_CHANGES_PRUNE_EVERY_MS until close. Never throws. */
  private startPruningEntityChanges(db: any): void {
    const prune = () =>
      pruneEntityChanges(db).catch((error: unknown) => logger('[Db] pruning entity_changes failed', error))
    void prune()
    this.pruneTimer = setInterval(() => void prune(), ENTITY_CHANGES_PRUNE_EVERY_MS)
    // Doesn't keep the process running
    this.pruneTimer.unref?.()
  }

  async close(): Promise<void> {
    this.openGeneration++
    this.closeOpenDb()
  }

  /** Closes the libsql client and forgets the database; open live queries complete. */
  private closeOpenDb(): void {
    const client = this.client
    if (this.pruneTimer) clearInterval(this.pruneTimer)
    this.pruneTimer = undefined
    this.closed$.next()
    this.db = undefined
    this.transactions = undefined
    this.client = undefined
    if (client && !client.closed) client.close()
  }

  async connectToDb(_pathToDir: string) {
    return {
      id: this.db ? this.db.constructor.name : '',
    }
  }

  async migrate(pathToDbDir: string, _dbName: string, _dbId: string) {
    if (!this.db) {
      throw new Error('Database not initialized. Call prepareDb first.')
    }

    await migrate(this.db, { migrationsFolder: pathToDbDir })
    const queryResult = await this.db.select().from(appState)
    logger('queryResult', queryResult)

    return this.db
  }

  /**
   * Polling-based liveQuery stub for Node. Prefer browser reactive queries in UI apps. Completes
   * when the database closes (`close()`, `client.stop()`).
   */
  liveQuery<T>(query: ((sql: any) => any) | any): Observable<T[]> {
    if (!this.db) {
      throw new Error('Database not initialized. Call prepareDb first.')
    }

    const pollInterval = 1000

    if (typeof query === 'function') {
      throw new Error(
        'SQL tag functions are not supported in node liveQuery stub implementation. Use Drizzle query builders instead.',
      )
    }

    const queryBuilder = query

    return interval(pollInterval).pipe(
      startWith(0),
      switchMap(async () => {
        try {
          const result = await Promise.resolve(queryBuilder)
          return result as T[]
        } catch (error) {
          logger('[Db.liveQuery] Error executing query:', error)
          throw error
        }
      }),
      distinctUntilChanged((prev, curr) => {
        return JSON.stringify(prev) === JSON.stringify(curr)
      }),
      takeUntil(this.closed$),
    )
  }
}

BaseDb.configure(new NodeDb())

const _check: IDb = new NodeDb()
void _check
