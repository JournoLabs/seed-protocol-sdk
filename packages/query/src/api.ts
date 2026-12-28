import { keepAttestationsFromRefAttester } from '@seedprotocol/eas'
import { initializeQueryPlatform } from './bootstrap.js'
import {
  assembleSeedRecords,
  assembleSeedsWithDependencies,
  readAtOf,
  rehydrateUnreadStorage,
  type SeedDependencies,
} from './assembleSeeds.js'
import { assembleSeedChangelogs } from './assembleChangelog.js'
import {
  buildAssembleOptionsKey,
  getQueryCacheManager,
} from './cache/index.js'
import {
  checkedAtFor,
  checkWindowAged,
  findChangedItems,
  findChangedSeeds,
  nowSeconds,
  type ItemChangeCheck,
} from './cache/changes.js'
import type { CachedCollectionData, CachedItemData, CachedRecordMeta } from './cache/types.js'
import {
  normalizeSourceMode,
  resolveQuerySource,
  getRemoteQueryDataSource,
} from './source/index.js'
import { createAsOfQueryDataSource } from './source/asOf.js'
import { listedModelNames } from './queryModels.js'
import type { QueryDataSource, SeedListFilter, SeedListNames } from './source/types.js'
import {
  toSeedPropertyAttestation,
  versionHistory,
  type SeedAttestations,
  type SeedPropertyAttestation,
} from './seedAttestations.js'
import type {
  AssembleOptions,
  GetSeedOptions,
  GetSeedResult,
  GetSeedsOptions,
  QueryBySchemaOptions,
  QueryBySchemaResult,
  AttestationLike,
  SeedRecord,
  VersionPin,
} from './types.js'

const NO_DEPENDENCIES: SeedDependencies = { refUIDs: [], ids: [] }

function shouldUseCache(
  options: AssembleOptions | undefined,
  allowCache: boolean,
): boolean {
  if (!allowCache) return false
  if (options?.cache === false) return false
  return getQueryCacheManager().enabled
}

function wantsChangelog(include: GetSeedOptions['include']): boolean {
  return include === 'data+changelog' || include === 'changelog'
}

function wantsData(include: GetSeedOptions['include']): boolean {
  return include !== 'changelog'
}

type Assembled = {
  records: SeedRecord[]
  dependencies: Map<string, SeedDependencies>
}

/** A page's records, how many Seeds the listing returned for it, and whether more follow. */
type ListedAssembled = Assembled & { listed: number; hasMore: boolean }

/**
 * What a listing by `name` reads: the model's EAS name and, with models set that say it was renamed
 * (ADR 0043), its earlier ones.
 */
function listingOf(name: string): { schemaName: string; names: SeedListNames } {
  const { current, earlier } = listedModelNames(name)
  return { schemaName: current, names: earlier.length > 0 ? { earlierNames: earlier } : {} }
}

/** Records of listed seeds, each with the name it is attested under when the listing reads several. */
const assembleListed = (
  schemaName: string,
  names: SeedListNames,
  seeds: AttestationLike[],
  options: AssembleOptions | undefined,
  dataSource: QueryDataSource,
  readAt: number,
) =>
  names.earlierNames
    ? assembleSeedRecords(seeds, options, dataSource, { readAt })
    : assembleSeedsWithDependencies(schemaName, seeds, options, dataSource, { readAt })

async function fetchAndAssemble(
  schemaName: string,
  limit: number,
  skip: number,
  filter: SeedListFilter & SeedListNames,
  options: AssembleOptions | undefined,
  dataSource: QueryDataSource,
  readAt: number,
): Promise<ListedAssembled> {
  // One Seed past the page says whether more follow; it isn't assembled.
  const read = await dataSource.listSeedsBySchemaName(schemaName, { limit: limit + 1, skip, ...filter })
  const seeds = read.slice(0, limit)
  const assembled = await assembleListed(schemaName, filter, seeds, options, dataSource, readAt)
  return { ...assembled, listed: seeds.length, hasMore: read.length > limit }
}

/**
 * For `source: 'auto'`: try local first; if empty/miss, fall back to remote.
 */
async function withAutoFallbackForCollection<T extends Assembled>(
  mode: ReturnType<typeof normalizeSourceMode>,
  dataSource: QueryDataSource,
  run: (ds: QueryDataSource) => Promise<T>,
): Promise<{ assembled: T; dataSource: QueryDataSource; useQueryCache: boolean }> {
  const assembled = await run(dataSource)
  if (mode !== 'auto' || dataSource.kind !== 'local') {
    return {
      assembled,
      dataSource,
      useQueryCache: dataSource.kind === 'remote',
    }
  }
  if (assembled.records.length > 0) {
    return { assembled, dataSource, useQueryCache: false }
  }
  const remote = getRemoteQueryDataSource()
  return { assembled: await run(remote), dataSource: remote, useQueryCache: true }
}

/** Item-cache write-through for records assembled by a read that started at `startedAt`. */
async function writeThroughAssembled(
  assembled: Assembled,
  optionsKey: string,
  startedAt: number,
  seenChangeKeys: string[] = [],
): Promise<void> {
  await getQueryCacheManager().writeThroughItems(
    assembled.records.map((record) => ({
      record,
      optionsKey,
      dependencies: assembled.dependencies.get(record.seedUid) ?? NO_DEPENDENCIES,
      checkedAt: checkedAtFor(startedAt),
      seenChangeKeys,
      lastUpdated: startedAt,
    })),
  )
}

/**
 * What to check for changes on a cached collection: every cached seed's dependencies, minus the
 * seed's own uid in `ids`. The seed list leaves out revoked seeds, so a revoked listed seed drops
 * out of the list without a check; a revoked related seed is still checked through its parent.
 */
function collectionChangeChecks(cached: CachedCollectionData): Map<string, SeedDependencies> {
  const checks = new Map<string, SeedDependencies>()
  for (const item of cached.items) {
    const deps = cached.meta[item.seedUid]?.dependencies ?? NO_DEPENDENCIES
    checks.set(item.seedUid, {
      refUIDs: deps.refUIDs,
      ids: deps.ids.filter((uid) => uid !== item.seedUid),
    })
  }
  return checks
}

/**
 * The schema's first `limit` seeds, newest first, from the collection cache where they haven't
 * changed. The seed list itself is always fetched (it shows new and revoked seeds). Cached seeds
 * are checked for changes alongside it (see findChangedSeeds), all of them rather than only the
 * listed ones, so a warm read is one round; only new or changed seeds are assembled. The TTL
 * counts from the last full assembly.
 */
async function refreshCollection(
  schemaName: string,
  names: SeedListNames,
  limit: number,
  options: QueryBySchemaOptions | undefined,
  optionsKey: string,
  dataSource: QueryDataSource,
): Promise<QueryBySchemaResult> {
  const cache = getQueryCacheManager()
  const startedAt = nowSeconds()
  const cached = await cache.getCollection(schemaName, optionsKey)
  const checks = cached ? collectionChangeChecks(cached) : undefined
  const [read, found] = await Promise.all([
    dataSource.listSeedsBySchemaName(schemaName, { limit: limit + 1, skip: 0, ...names }),
    cached && checks ? findChangedSeeds(dataSource, checks, cached) : undefined,
  ])
  // One Seed past the page says whether more follow; it isn't assembled.
  const listed = read.slice(0, limit)
  const hasMore = read.length > limit

  const cachedBySeedUid = new Map(cached?.items.map((item) => [item.seedUid, item]) ?? [])
  let changed = new Set<string>()
  let seenChangeKeys: string[] = []
  if (cached && checks) {
    if (found) {
      changed = found.changed
      seenChangeKeys = found.seenChangeKeys
    } else {
      changed = new Set(checks.keys())
    }
  }

  const toAssemble = listed.filter((seed) => !cachedBySeedUid.has(seed.id) || changed.has(seed.id))
  const fresh =
    toAssemble.length > 0
      ? await assembleListed(schemaName, names, toAssemble, options, dataSource, startedAt)
      : { records: [], dependencies: new Map<string, SeedDependencies>() } satisfies Assembled
  const freshBySeedUid = new Map(fresh.records.map((record) => [record.seedUid, record]))

  // Cached seeds kept as they are, but a body no gateway had when cached is read again.
  await Promise.all(
    listed.map(async (seed) => {
      const kept = cachedBySeedUid.get(seed.id)
      if (!kept || changed.has(seed.id) || freshBySeedUid.has(seed.id)) return
      const reread = await rehydrateUnreadStorage(kept, dataSource)
      if (!sameUnreadStorage(reread, kept)) cachedBySeedUid.set(seed.id, reread)
    }),
  )

  // In list order. A changed seed that no longer assembles (every version revoked) drops out,
  // as do cached seeds no longer listed (revoked, or pushed past `limit`).
  const items: SeedRecord[] = []
  const meta: Record<string, CachedRecordMeta> = {}
  for (const seed of listed) {
    const record = freshBySeedUid.get(seed.id)
    if (record) {
      items.push(record)
      meta[seed.id] = {
        dependencies: fresh.dependencies.get(seed.id) ?? NO_DEPENDENCIES,
        builtAt: startedAt,
      }
    } else if (cached && !changed.has(seed.id) && cachedBySeedUid.has(seed.id)) {
      items.push(cachedBySeedUid.get(seed.id)!)
      meta[seed.id] = cached.meta[seed.id] ?? { dependencies: NO_DEPENDENCIES, builtAt: startedAt }
    }
  }

  const unchanged =
    !!cached &&
    fresh.records.length === 0 &&
    items.length === cached.items.length &&
    items.every((item, i) => item === cached.items[i])
  if (cached && unchanged && !checkWindowAged(cached, startedAt)) {
    return { items, limit, skip: 0, listed: listed.length, hasMore, etag: cached.etag }
  }
  if (cached) cache.recordRefresh()

  const stored = await cache.setCollection(schemaName, optionsKey, {
    items,
    meta,
    checkedAt: checkedAtFor(startedAt),
    seenChangeKeys,
    lastUpdated: cached?.lastUpdated ?? startedAt,
  })
  await writeThroughAssembled(fresh, optionsKey, startedAt, seenChangeKeys)
  // The cached records (frozen outside production), so a fresh result behaves like a cache hit.
  return {
    items: stored ? [...stored.items] : items,
    limit,
    skip: 0,
    listed: listed.length,
    hasMore,
    etag: stored?.etag,
  }
}

/** Hex digits a uid prefix needs, so a stray short value can't list most of a schema. */
const MIN_UID_PREFIX_HEX_DIGITS = 4

/**
 * `0x` + lowercase hex for a seed UID prefix given with or without `0x`, in any case (EAS indexes
 * UIDs lowercase and matches prefixes case-sensitively). Null when it isn't 4–64 hex digits.
 */
export function normalizeUidPrefix(prefix: string): string | null {
  const hex = prefix.trim().toLowerCase().replace(/^0x/, '')
  if (hex.length < MIN_UID_PREFIX_HEX_DIGITS || hex.length > 64) return null
  if (!/^[0-9a-f]+$/.test(hex)) return null
  return `0x${hex}`
}

/**
 * Lowercase `0x` + 40 hex for each entry that is an address (with or without `0x`, any case),
 * without duplicates. Null when none is.
 */
export function normalizeAttesters(attesters: readonly string[]): string[] | null {
  const out = new Set<string>()
  for (const attester of attesters) {
    const hex = attester.trim().toLowerCase().replace(/^0x/, '')
    if (/^[0-9a-f]{40}$/.test(hex)) out.add(`0x${hex}`)
  }
  return out.size > 0 ? [...out] : null
}

/**
 * The schema's Seeds as SeedRecords. Like `getSeed` and `getSeeds`, a Seed with no
 * Version from its attester, or whose Versions were all revoked, is left out; `limit` and `skip`
 * count listed Seeds, so a page can come back shorter than `limit`, even empty, with more after
 * it. `listed` is the number of Seeds listed for the page and `hasMore` says whether the listing
 * goes on: page on (`skip += listed`) while `hasMore` is true. `name` is the model name in any form (`BlogPost`, `blog_post`); records, cache keys
 * and the listing use its EAS name (`blog_post`), as a read by uid does.
 *
 * With models set (`setQueryModels`), a model that was renamed is listed with the Seeds published
 * under its `previousNames`, in one order, whichever of its names is given. Each record's
 * `schemaName` is the name its Seed is attested under, as `getSeed` gives it.
 */
export async function queryBySchema(
  name: string,
  options?: QueryBySchemaOptions,
): Promise<QueryBySchemaResult> {
  await initializeQueryPlatform({ source: normalizeSourceMode(options?.source) })
  const { schemaName, names } = listingOf(name)
  const limit = options?.limit ?? 100
  const skip = options?.skip ?? 0
  const mode = normalizeSourceMode(options?.source)
  const resolved = resolveQuerySource(mode)
  const optionsKey = buildAssembleOptionsKey(options)

  const filter: SeedListFilter & SeedListNames = { ...names }
  if (options?.uidPrefix !== undefined) {
    const uidPrefix = normalizeUidPrefix(options.uidPrefix)
    if (!uidPrefix) return { items: [], limit, skip, listed: 0, hasMore: false }
    filter.uidPrefix = uidPrefix
  }
  if (options?.attesters !== undefined) {
    const attesters = normalizeAttesters(options.attesters)
    if (!attesters) return { items: [], limit, skip, listed: 0, hasMore: false }
    filter.attesters = attesters
  }
  const filtered = filter.uidPrefix !== undefined || filter.attesters !== undefined

  const runAssemble = (ds: QueryDataSource): Promise<ListedAssembled> =>
    fetchAndAssemble(schemaName, limit, skip, filter, options, ds, startedAt)

  // Collection cache only for the remote, skip=0 working set (a filtered listing isn't one)
  if (
    !filtered &&
    shouldUseCache(options, resolved.useQueryCache) &&
    skip === 0 &&
    resolved.dataSource.kind === 'remote'
  ) {
    const cache = getQueryCacheManager()
    const lockKey = `${schemaName}\n${optionsKey}\n${limit}`
    const maxAge = options?.maxAge ?? cache.getConfig().maxAge ?? 0
    return cache.withRefreshLock(lockKey, async () => {
      if (maxAge > 0) {
        const recent = await cache.getCheckedCollection(lockKey, schemaName, optionsKey, maxAge)
        if (recent) {
          const { collection, listed, hasMore } = recent
          return { items: [...collection.items], limit, skip: 0, listed, hasMore, etag: collection.etag }
        }
      }
      const result = await refreshCollection(
        schemaName,
        names,
        limit,
        options,
        optionsKey,
        resolved.dataSource,
      )
      if (result.etag) cache.markCollectionChecked(lockKey, result.etag, result.listed, result.hasMore)
      return result
    })
  }

  const startedAt = nowSeconds()
  const {
    assembled,
    dataSource: used,
    useQueryCache,
  } = await withAutoFallbackForCollection(mode, resolved.dataSource, (ds) =>
    runAssemble(ds),
  )

  if (shouldUseCache(options, useQueryCache) && used.kind === 'remote') {
    await writeThroughAssembled(assembled, optionsKey, startedAt)
  }
  return { items: assembled.records, limit, skip, listed: assembled.listed, hasMore: assembled.hasMore }
}

/**
 * Cached items, by seedUid, for the seeds whose dependencies haven't changed since each was last
 * checked (one change request for all; see findChangedItems). Changed items are dropped so the
 * caller assembles them again.
 */
async function getUnchangedCachedItems(
  requests: Array<{ seedUid: string; optionsKey: string }>,
  dataSource: QueryDataSource,
): Promise<Map<string, GetSeedResult>> {
  const cache = getQueryCacheManager()
  const cachedBySeedUid = new Map<string, CachedItemData>()
  await Promise.all(
    requests.map(async ({ seedUid, optionsKey }) => {
      const cached = await cache.getItem(seedUid, optionsKey)
      if (cached) cachedBySeedUid.set(seedUid, cached)
    }),
  )
  const hits = new Map<string, GetSeedResult>()
  if (cachedBySeedUid.size === 0) return hits

  const startedAt = nowSeconds()
  const checks = new Map<string, ItemChangeCheck>()
  for (const [seedUid, cached] of cachedBySeedUid) checks.set(seedUid, cached)
  const found = await findChangedItems(dataSource, checks)
  for (const [seedUid, cached] of cachedBySeedUid) {
    if (!found || found.changed.has(seedUid)) {
      await cache.clearItem(seedUid, cached.optionsKey)
      continue
    }
    // A body no gateway had when the record was cached is read again; EAS can't say it arrived.
    const record = await rehydrateUnreadStorage(cached.record, dataSource)
    const bodiesRead = !sameUnreadStorage(record, cached.record)
    if (bodiesRead || checkWindowAged(cached, startedAt)) {
      const stored = await cache.setItem({
        ...cached,
        record,
        ...(checkWindowAged(cached, startedAt) && {
          checkedAt: checkedAtFor(startedAt),
          seenChangeKeys: found.seenChangeKeys.get(seedUid) ?? [],
        }),
      })
      hits.set(seedUid, stored?.record ?? record)
      continue
    }
    hits.set(seedUid, cached.record)
  }
  return hits
}

/** Whether a re-read left the same bodies unread (so there's nothing new to cache). */
function sameUnreadStorage(a: SeedRecord, b: SeedRecord): boolean {
  const x = a.unreadStorage ?? []
  const y = b.unreadStorage ?? []
  return x.length === y.length && x.every((name, i) => name === y[i])
}

/**
 * UIDs (lowercase) of `seeds` that have a Version from the seed's attester, revoked ones included.
 * A seed without one has never been published: getSeed and getSeeds treat it as not found.
 */
function seedUidsWithVersions(seeds: AttestationLike[], versions: AttestationLike[]): Set<string> {
  return new Set(
    keepAttestationsFromRefAttester(versions, seeds).map((version) => version.refUID.toLowerCase()),
  )
}

/** The pin in `options`, if it names a version or a time. */
function pinOf(options: VersionPin | undefined): VersionPin | undefined {
  if (options?.versionUid === undefined && options?.asOf === undefined) return undefined
  return { versionUid: options.versionUid, asOf: options.asOf }
}

/** Requested UIDs, lowercase (EAS indexes them so and matches case-sensitively), with the first spelling given of each. */
function normalizeSeedUids(seedUids: readonly string[]): Map<string, string> {
  const givenByUid = new Map<string, string>()
  for (const given of seedUids) {
    if (typeof given !== 'string' || given.trim() === '') continue
    const uid = given.trim().toLowerCase()
    if (!givenByUid.has(uid)) givenByUid.set(uid, given.trim())
  }
  return givenByUid
}

/** The pins that name a version or a time, by lowercase seed UID. */
function activePinsByUid(pins: GetSeedsOptions['pins']): Map<string, VersionPin> {
  const active = new Map<string, VersionPin>()
  for (const [uid, given] of pins ?? []) {
    const pin = pinOf(given)
    if (pin) active.set(uid.trim().toLowerCase(), pin)
  }
  return active
}

/**
 * The seeds of `uids` the source has, with their Versions (revoked ones included). `toAssemble` is
 * in the order of `uids` and leaves out seeds without a schema name; `missing` are the uids whose
 * seed the source doesn't have, or has with no Versions.
 */
async function fetchPublishedSeeds(dataSource: QueryDataSource, uids: string[]) {
  const [seeds, versions] = await Promise.all([
    dataSource.getSeedsByUids(uids),
    dataSource.getVersionsForSeeds(uids, { includeRevoked: true }),
  ])
  const published = seedUidsWithVersions(seeds, versions)
  const seedByUid = new Map(
    seeds.filter((seed) => published.has(seed.id.toLowerCase())).map((seed) => [seed.id.toLowerCase(), seed]),
  )
  const toAssemble = uids
    .map((uid) => seedByUid.get(uid))
    .filter((seed): seed is AttestationLike => !!seed?.schema?.schemaNames?.[0]?.name)
  return { versions, seedByUid, toAssemble, missing: uids.filter((uid) => !seedByUid.has(uid)) }
}

/** `found` (by lowercase UID) keyed by the UIDs as given, in the order given. */
function keyAsGiven<T>(givenByUid: ReadonlyMap<string, string>, found: ReadonlyMap<string, T>): Map<string, T> {
  const result = new Map<string, T>()
  for (const [uid, given] of givenByUid) {
    const value = found.get(uid)
    if (value !== undefined) result.set(given, value)
  }
  return result
}

/** One seed, read as `getSeeds` reads it, or null when `getSeeds` would leave it out. */
export async function getSeed(
  seedUid: string,
  options?: GetSeedOptions,
): Promise<GetSeedResult | null> {
  await initializeQueryPlatform({ source: normalizeSourceMode(options?.source) })
  const [uid] = normalizeSeedUids([seedUid]).keys()
  if (!uid) return null
  const pin = pinOf(options)
  const found = await readSeeds([uid], pin ? new Map([[uid, pin]]) : new Map(), options)
  return found.get(uid) ?? null
}

/**
 * Many seeds, of any schemas, keyed by UID as given (first spelling of each, in order). Seeds
 * not found, revoked, or without their pinned version are left out. Uncached seeds are
 * assembled together, in one set of requests (see assembleSeedRecords), and cached ones are
 * checked for changes in one request; records are shared with `getSeed` (same item cache).
 * A seed can be read at one version per call.
 */
export async function getSeeds(
  seedUids: readonly string[],
  options?: GetSeedsOptions,
): Promise<Map<string, GetSeedResult>> {
  await initializeQueryPlatform({ source: normalizeSourceMode(options?.source) })
  const givenByUid = normalizeSeedUids(seedUids)
  if (givenByUid.size === 0) return new Map()
  return keyAsGiven(givenByUid, await readSeeds([...givenByUid.keys()], activePinsByUid(options?.pins), options))
}

/** The read behind getSeed and getSeeds: `requested` and the keys of `pins` and of the result are lowercase. */
async function readSeeds(
  requested: string[],
  pins: ReadonlyMap<string, VersionPin>,
  options: AssembleOptions & Pick<GetSeedsOptions, 'include' | 'changelog'> | undefined,
): Promise<Map<string, GetSeedResult>> {
  // Built before any request, because it throws on an option it doesn't know.
  const optionsKeys = new Map(
    requested.map((uid) => [uid, buildAssembleOptionsKey({ ...options, ...pins.get(uid) })]),
  )

  const mode = normalizeSourceMode(options?.source)
  const resolved = resolveQuerySource(mode)
  const found = new Map<string, GetSeedResult>()
  const include = options?.include ?? 'data'
  // One value for every record this call assembles; cached records keep their own.
  const readAt = nowSeconds()

  /** Reads `uids` from `dataSource` into `found`; returns the ones whose seed it doesn't have. */
  const readFrom = async (
    dataSource: QueryDataSource,
    allowCache: boolean,
    uids: string[],
  ): Promise<string[]> => {
    const useCache = shouldUseCache(options, allowCache) && dataSource.kind === 'remote'
    let toFetch = uids
    if (useCache) {
      const hits = await getUnchangedCachedItems(
        uids.map((seedUid) => ({ seedUid, optionsKey: optionsKeys.get(seedUid)! })),
        dataSource,
      )
      for (const [seedUid, record] of hits) found.set(seedUid, record)
      toFetch = uids.filter((uid) => !hits.has(uid))
    }
    if (toFetch.length === 0) return []

    const startedAt = nowSeconds()
    const { versions, toAssemble, missing } = await fetchPublishedSeeds(dataSource, toFetch)

    const read = wantsChangelog(include)
      ? await assembleSeedChangelogs(toAssemble, versions, options, dataSource)
      : undefined
    const changelogs = read?.changelogs
    // With a changelog, the data comes from the properties it read.
    const assembled = wantsData(include)
      ? await assembleSeedRecords(toAssemble, options, dataSource, {
          versions,
          pins,
          properties: read?.properties,
          readAt,
        })
      : changelogOnlyRecords(toAssemble, changelogs!, dataSource.kind === 'remote' ? { readAt, pins } : undefined)
    for (const assembledRecord of assembled.records) {
      const key = assembledRecord.seedUid.toLowerCase()
      const changes = changelogs?.get(key)
      const record: GetSeedResult = changes ? { ...assembledRecord, changelog: changes.changelog } : assembledRecord
      let dependencies = assembled.dependencies.get(assembledRecord.seedUid) ?? {
        refUIDs: [assembledRecord.seedUid],
        ids: [assembledRecord.seedUid],
      }
      if (changes) {
        // Property changes on any version of the seed change its changelog.
        dependencies = { refUIDs: [...new Set([...dependencies.refUIDs, ...changes.versionUids])], ids: dependencies.ids }
      }
      let result: GetSeedResult = record
      if (useCache) {
        const stored = await getQueryCacheManager().setItem({
          record,
          optionsKey: optionsKeys.get(key)!,
          dependencies,
          checkedAt: checkedAtFor(startedAt),
          seenChangeKeys: [],
          lastUpdated: startedAt,
        })
        // The cached record (frozen outside production), so a fresh result behaves like a cache hit.
        if (stored) result = stored.record
      }
      found.set(key, result)
    }
    return missing
  }

  const missing = await readFrom(resolved.dataSource, resolved.useQueryCache, requested)
  // auto: seeds the local source doesn't have → remote
  if (missing.length > 0 && mode === 'auto' && resolved.dataSource.kind === 'local') {
    await readFrom(getRemoteQueryDataSource(), true, missing)
  }

  return found
}

/**
 * `getSeed`'s `include: 'changelog'` record for each seed with a live Version: no `data`, and the
 * newest live Version as `versionUid`. A seed whose Versions are all revoked is left out.
 */
function changelogOnlyRecords(
  seeds: readonly AttestationLike[],
  changelogs: ReadonlyMap<string, { latestVersionUid: string }>,
  /** Set when the seeds were read from EAS. */
  remote: { readAt: number; pins: ReadonlyMap<string, VersionPin> } | undefined,
): { records: SeedRecord[]; dependencies: Map<string, SeedDependencies> } {
  const records: SeedRecord[] = []
  const dependencies = new Map<string, SeedDependencies>()
  for (const seed of seeds) {
    const latestVersionUid = changelogs.get(seed.id.toLowerCase())?.latestVersionUid
    if (!latestVersionUid) continue
    records.push({
      seedUid: seed.id,
      schemaName: seed.schema!.schemaNames![0]!.name,
      attester: seed.attester,
      timeCreated: seed.timeCreated,
      versionUid: latestVersionUid,
      data: {},
      ...(remote && { readAt: readAtOf(remote.readAt, remote.pins.get(seed.id.toLowerCase())) }),
    } as SeedRecord)
    dependencies.set(seed.id, { refUIDs: [seed.id, latestVersionUid], ids: [seed.id] })
  }
  return { records, dependencies }
}

/** Options for getSeedAttestations. */
export type GetSeedAttestationsOptions = Pick<GetSeedsOptions, 'source' | 'pins'> & {
  /**
   * Unix seconds. Read what EAS held then, by readSeedAtTime's rule: attestations made later are
   * left out, one revoked later counts as live, and a Seed revoked by then is left out. Reads EAS,
   * so `source: 'local'` is refused (local rows don't record what EAS held at a time) and `'auto'`
   * reads remote. Applies to every
   * seed; a pin's own `asOf` or `versionUid` narrows it further.
   */
  asOf?: number
}

/**
 * Each seed's record with the property attestations it is assembled from, as attested: EAS field
 * name, type and value, plus the seed's Version history. For exports that need the on-chain types
 * (`@seedprotocol/rdf`), which a `SeedRecord` doesn't keep. Same seeds, versions and pins as
 * getSeeds; records are assembled with `relations: 'uids'`, without storage hydration, and never
 * read from or written to the query cache. Keyed as given; seeds that aren't found are left out.
 */
export async function getSeedAttestations(
  seedUids: readonly string[],
  options?: GetSeedAttestationsOptions,
): Promise<Map<string, SeedAttestations>> {
  const asOf = options?.asOf
  if (asOf !== undefined) {
    if (!Number.isFinite(asOf)) throw new RangeError(`asOf must be unix seconds, got ${asOf}`)
    if (options?.source === 'local') {
      throw new Error("getSeedAttestations: asOf reads EAS, so it can't be used with source: 'local'")
    }
  }
  await initializeQueryPlatform({ source: asOf === undefined ? normalizeSourceMode(options?.source) : 'remote' })

  const givenByUid = normalizeSeedUids(seedUids)
  const requested = [...givenByUid.keys()]
  if (requested.length === 0) return new Map()

  const pins = activePinsByUid(options?.pins)
  if (asOf !== undefined) {
    for (const uid of requested) {
      const pin = pins.get(uid)
      pins.set(uid, { ...pin, asOf: Math.min(asOf, pin?.asOf ?? asOf) })
    }
  }

  const mode = asOf === undefined ? normalizeSourceMode(options?.source) : 'remote'
  const resolved =
    asOf === undefined ? resolveQuerySource(mode) : { dataSource: createAsOfQueryDataSource(asOf) }
  const found = new Map<string, SeedAttestations>()
  const readAt = nowSeconds()

  /** Reads `uids` from `dataSource` into `found`; returns the ones whose seed it doesn't have. */
  const readFrom = async (dataSource: QueryDataSource, uids: string[]): Promise<string[]> => {
    const { versions, seedByUid, toAssemble, missing } = await fetchPublishedSeeds(dataSource, uids)
    const assembled = await assembleSeedRecords(
      toAssemble,
      { relations: 'uids', hydrateStorage: false },
      dataSource,
      { versions, pins, readAt },
    )
    for (const record of assembled.records) {
      const properties = (assembled.properties.get(record.seedUid) ?? [])
        .map(toSeedPropertyAttestation)
        .filter((p): p is SeedPropertyAttestation => p !== null)
      found.set(record.seedUid.toLowerCase(), {
        record,
        properties,
        versions: versionHistory(record, seedByUid.get(record.seedUid.toLowerCase()), versions),
      })
    }
    return missing
  }

  const missing = await readFrom(resolved.dataSource, requested)
  // auto: seeds the local source doesn't have → remote
  if (missing.length > 0 && mode === 'auto' && resolved.dataSource.kind === 'local') {
    await readFrom(getRemoteQueryDataSource(), missing)
  }

  return keyAsGiven(givenByUid, found)
}

/**
 * Query seeds of a schema created within a calendar month, in UTC. A renamed model's earlier names
 * are read as {@link queryBySchema} reads them.
 * No collection cache; may write-through to item cache when remote.
 */
export async function queryBySchemaForMonth(
  name: string,
  year: number,
  month: number,
  options?: AssembleOptions,
): Promise<SeedRecord[]> {
  await initializeQueryPlatform({ source: normalizeSourceMode(options?.source) })
  const { schemaName, names } = listingOf(name)
  const mode = normalizeSourceMode(options?.source)
  const resolved = resolveQuerySource(mode)

  const startedAt = nowSeconds()
  const run = async (ds: QueryDataSource) => {
    const seeds = await ds.listSeedsBySchemaNameForMonth(
      schemaName,
      year,
      month,
      ...(names.earlierNames ? [names] : []),
    )
    return assembleListed(schemaName, names, seeds, options, ds, startedAt)
  }

  const { assembled, dataSource: used, useQueryCache } =
    await withAutoFallbackForCollection(mode, resolved.dataSource, run)

  if (shouldUseCache(options, useQueryCache) && used.kind === 'remote') {
    await writeThroughAssembled(assembled, buildAssembleOptionsKey(options), startedAt)
  }

  return assembled.records
}
