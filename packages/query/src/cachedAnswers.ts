import type { SeedDependencies } from './assembleSeeds.js'
import { getQueryCacheManager } from './cache/index.js'
import { checkedAtFor, checkWindowAged, findChangedItems, nowSeconds, type ItemChangeCheck } from './cache/changes.js'
import type { CachedPairData } from './cache/types.js'
import type { QueryDataSource } from './source/types.js'

/** An answer read from EAS and what it depends on, for the cache's change check. */
export type ReadAnswer<T> = { answer: T; dependencies: SeedDependencies }

/**
 * Answers for each of `uids` (lowercase, distinct): from the cache where one is stored and EAS
 * shows no change to what it depends on, else from `read`, which gets the uids still missing and
 * returns an answer for each. Cached under `keyFor(uid)` when `useCache` is true.
 */
export async function cachedAnswers<T>(
  source: QueryDataSource,
  uids: string[],
  keyFor: (uid: string) => string,
  read: (missing: string[]) => Promise<Map<string, ReadAnswer<T>>>,
  useCache: boolean,
): Promise<Map<string, T>> {
  const cache = getQueryCacheManager()
  const answers = new Map<string, T>()

  if (useCache) {
    const checks = new Map<string, ItemChangeCheck>()
    const cachedByUid = new Map<string, CachedPairData<T>>()
    for (const uid of uids) {
      const cached = cache.getPairAnswer<T>(keyFor(uid))
      if (!cached) continue
      cachedByUid.set(uid, cached)
      checks.set(uid, cached)
    }
    if (checks.size > 0) {
      const startedAt = nowSeconds()
      const found = await findChangedItems(source, checks)
      for (const [uid, cached] of cachedByUid) {
        if (!found || found.changed.has(uid)) {
          cache.clearPairAnswer(keyFor(uid))
          continue
        }
        if (checkWindowAged(cached, startedAt)) {
          cache.setPairAnswer(keyFor(uid), {
            ...cached,
            checkedAt: checkedAtFor(startedAt),
            seenChangeKeys: found.seenChangeKeys.get(uid) ?? [],
          })
        }
        answers.set(uid, cached.answer)
      }
    }
  }

  const missing = uids.filter((uid) => !answers.has(uid))
  if (missing.length > 0) {
    const startedAt = nowSeconds()
    for (const [uid, { answer, dependencies }] of await read(missing)) {
      answers.set(uid, answer)
      if (useCache) {
        cache.setPairAnswer(keyFor(uid), {
          answer,
          dependencies,
          checkedAt: checkedAtFor(startedAt),
          seenChangeKeys: [],
          lastUpdated: startedAt,
        })
      }
    }
  }
  return answers
}

/** Attester (lowercase) by seed uid, for the seeds EAS returns live. */
export async function seedAttesters(source: QueryDataSource, uids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (uids.length === 0) return out
  for (const seed of await source.getSeedsByUids(uids)) {
    if (seed.attester && !seed.revoked) out.set(seed.id.toLowerCase(), seed.attester.toLowerCase())
  }
  return out
}
