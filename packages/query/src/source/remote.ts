import {
  getSeedsBySchemaName,
  getSeedsByUidsFromEas,
  getAttestationChangesSince,
  getItemVersionsFromEas,
  getItemPropertiesFromEas,
  getPairHalvesFromEas,
  getAttestationsFromEas,
} from '@seedprotocol/eas'
import type { AttestationLike } from '../types.js'
import type { QueryDataSource, SeedListFilter, SeedListNames } from './types.js'

/** Seeds per request of a month listing. */
const MONTH_PAGE_SIZE = 1000

/** The UTC calendar month as unix seconds: `startTs` inclusive, `endTs` (next month) exclusive. */
export function monthBoundsUnix(year: number, month: number): { startTs: number; endTs: number } {
  return {
    startTs: Date.UTC(year, month - 1, 1) / 1000,
    endTs: Date.UTC(year, month, 1) / 1000,
  }
}

/**
 * Default remote data source: EAS GraphQL (+ callers hydrate via Arweave).
 */
export function createRemoteQueryDataSource(): QueryDataSource {
  return {
    kind: 'remote',

    async getSeedByUid(seedUid: string): Promise<AttestationLike | null> {
      const [seed] = await getSeedsByUidsFromEas({ uids: [seedUid] })
      return (seed as AttestationLike | undefined) ?? null
    },

    async listSeedsBySchemaName(
      schemaName: string,
      opts: { limit: number; skip: number } & SeedListFilter & SeedListNames,
    ): Promise<AttestationLike[]> {
      return (await getSeedsBySchemaName(schemaName, opts.limit, opts.skip, {
        uidPrefix: opts.uidPrefix,
        attesters: opts.attesters,
        earlierNames: opts.earlierNames,
      })) as AttestationLike[]
    },

    async listSeedsBySchemaNameForMonth(
      schemaName: string,
      year: number,
      month: number,
      opts?: SeedListNames,
    ): Promise<AttestationLike[]> {
      const { startTs, endTs } = monthBoundsUnix(year, month)
      const seeds = new Map<string, AttestationLike>()
      // Newest first. Each page starts at the second the last one ended in, not at an offset, so a
      // seed created or revoked between requests shifts nothing out of the listing.
      let before = endTs
      let skip = 0
      for (;;) {
        const page = (await getSeedsBySchemaName(schemaName, MONTH_PAGE_SIZE, skip, {
          timeCreated: { gte: startTs, lt: before },
          earlierNames: opts?.earlierNames,
        })) as AttestationLike[]
        for (const seed of page) seeds.set(seed.id, seed)
        if (page.length < MONTH_PAGE_SIZE) return [...seeds.values()]
        const oldest = page[page.length - 1]!.timeCreated
        if (oldest + 1 < before) {
          before = oldest + 1
          skip = 0
        } else {
          // The whole page is from the second `before` already ends at.
          skip += MONTH_PAGE_SIZE
        }
      }
    },

    async getVersionsForSeed(seedUid: string): Promise<AttestationLike[]> {
      return (await getItemVersionsFromEas({
        seedUids: [seedUid],
      })) as AttestationLike[]
    },

    async getVersionsForSeeds(
      seedUids: string[],
      opts?: { includeRevoked?: boolean },
    ): Promise<AttestationLike[]> {
      if (seedUids.length === 0) return []
      // The query fields include `revoked`, so revoked versions come back marked.
      return (await getItemVersionsFromEas({
        seedUids,
        excludeRevoked: !opts?.includeRevoked,
      })) as AttestationLike[]
    },

    async getPropertiesForVersionUids(
      versionUids: string[],
    ): Promise<AttestationLike[]> {
      if (versionUids.length === 0) return []
      return (await getItemPropertiesFromEas({
        versionUids,
      })) as AttestationLike[]
    },

    async getSeedsByUids(uids: string[]): Promise<AttestationLike[]> {
      if (uids.length === 0) return []
      return (await getSeedsByUidsFromEas({ uids })) as AttestationLike[]
    },

    async listChangesSince(opts) {
      return getAttestationChangesSince(opts)
    },

    async listPairHalves(opts) {
      return getPairHalvesFromEas(opts)
    },

    async listAttestations(opts) {
      return getAttestationsFromEas(opts)
    },
  }
}

let remoteSingleton: QueryDataSource | null = null

export function getRemoteQueryDataSource(): QueryDataSource {
  if (!remoteSingleton) {
    remoteSingleton = createRemoteQueryDataSource()
  }
  return remoteSingleton
}

