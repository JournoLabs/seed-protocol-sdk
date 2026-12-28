import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import {
  relationsModeOf,
  type ChangelogInclude,
  type GetSeedOptions,
  type GetSeedResult,
  type RelationsMode,
  type SeedRecord,
} from '../types.js'
import type { SeedDependencies } from '../assembleSeeds.js'
import { queryModelsFingerprint } from '../queryModels.js'

/**
 * How a cached entry is kept current: changes (see QueryDataSource.listChangesSince) after
 * `checkedAt` have not been looked at yet. Each check's window overlaps the previous one, so a
 * change already applied can be seen again; `seenChangeKeys` lists those to skip.
 */
export type ChangeCheck = {
  /** Unix seconds. */
  checkedAt: number
  seenChangeKeys: string[]
}

/** Per-record bookkeeping in a cached collection. */
export type CachedRecordMeta = {
  dependencies: SeedDependencies
  /** Unix seconds when the record was assembled. */
  builtAt: number
}

/**
 * Cached collection working set for a schema and assemble options (skip=0 page).
 */
export type CachedCollectionData = ChangeCheck & {
  items: SeedRecord[]
  /** By seedUid. */
  meta: Record<string, CachedRecordMeta>
  /** Unix seconds of the last full assembly; the TTL counts from here. */
  lastUpdated: number
  etag: string
}

/**
 * Cached single-seed assembly result (may include changelog).
 */
export type CachedItemData = ChangeCheck & {
  record: GetSeedResult
  dependencies: SeedDependencies
  /** Unix seconds when the record was assembled; the TTL counts from here. */
  lastUpdated: number
  etag: string
  /** Fingerprint of assemble options used when caching. */
  optionsKey: string
}

/**
 * A cached pair read answer (see pairs.ts) for one seed: kept in memory only, and checked for
 * changes like an item before reuse.
 */
export type CachedPairData<T = unknown> = ChangeCheck & {
  answer: T
  dependencies: SeedDependencies
  /** Unix seconds when the answer was read; the TTL counts from here. */
  lastUpdated: number
}

export type QueryCacheConfig = {
  ttl: number
  cacheDir: string
  enabled: boolean
  /**
   * Seconds after a collection was last checked during which `queryBySchema` returns it without
   * any request (see QueryBySchemaOptions.maxAge). 0 (the default) checks on every read.
   */
  maxAge?: number
  /**
   * Deep-freeze records as they enter the memory cache (set, or loaded from the persistent layer).
   * Default: on unless NODE_ENV=production.
   */
  freezeRecords?: boolean
}

export type QueryCacheStats = {
  hits: number
  misses: number
  refreshes: number
  errors: number
}

/** Optional disk (or other) layer under CacheManager. Browser graphs omit this. */
export type PersistentCache = {
  getCollection(schemaName: string, optionsKey: string): Promise<CachedCollectionData | null>
  setCollection(schemaName: string, optionsKey: string, data: CachedCollectionData): Promise<void>
  getItem(seedUid: string, optionsKey: string): Promise<CachedItemData | null>
  setItem(data: CachedItemData): Promise<void>
  clearItem(seedUid: string, optionsKey: string): Promise<void>
  /** Every options variant of the schema's collection. */
  clearCollection(schemaName: string): Promise<void>
  clearAll(): Promise<void>
}

function includeCode(include?: ChangelogInclude): string {
  if (!include || include === 'data') return ''
  if (include === 'data+changelog') return 'i1'
  return 'i2' // changelog
}

const RELATIONS_CODES: Record<RelationsMode, string> = { expand: 'e8', uids: 'e9' }

/**
 * Build a stable key for assemble options that affect cached payloads.
 * Relations modes map to `e8` (expand) and `e9` (uids). The codes change whenever a record's shape
 * does, so no stored payload of an old shape is read: e1, e0 and e2 until relation keys became the
 * same in every mode, then e3 and e5 until only `bytes32` properties counted as relations, then e6
 * and e7 until records carried `readAt`.
 */
export function buildAssembleOptionsKey(options?: {
  relations?: RelationsMode
  hydrateStorage?: boolean
  include?: ChangelogInclude
  changelog?: GetSeedOptions['changelog']
  versionUid?: string
  asOf?: number
}): string {
  const hydrate = options?.hydrateStorage !== false
  let base = `${RELATIONS_CODES[relationsModeOf(options)]}-h${hydrate ? 1 : 0}`
  // List relation keys follow the models set (setQueryModels)
  const models = queryModelsFingerprint()
  if (models) base += `-m${models}`
  if (options?.versionUid !== undefined) base += `-v${options.versionUid.toLowerCase()}`
  if (options?.asOf !== undefined) base += `-a${options.asOf}`

  const inc = includeCode(options?.include)
  if (!inc) return base

  const gran = options?.changelog?.granularity === 'property' ? 'gp' : 'gv'
  const since =
    typeof options?.changelog?.since === 'number'
      ? `s${options.changelog.since}`
      : 's0'
  const limit =
    typeof options?.changelog?.limit === 'number'
      ? `l${options.changelog.limit}`
      : 'l0'
  return `${base}-${inc}-${gran}-${since}-${limit}`
}

/**
 * `name` as one path segment: letters, digits, `-` and `_`. A name of up to 120 of those is returned
 * as it is. In any other, the rest become `_`, it is cut to 120, and a hash of the whole name is
 * added, so two names don't share a file.
 */
export function toPathSegment(name: string): string {
  const safe = name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120)
  return safe === name ? name : `${safe}-${bytesToHex(sha256(utf8ToBytes(name))).slice(0, 16)}`
}
