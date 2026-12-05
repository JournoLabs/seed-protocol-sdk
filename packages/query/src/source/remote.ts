import {
  getSeedsBySchemaName,
  getSeedsByUidsFromEas,
  getAttestationChangesSince,
  getItemVersionsFromEas,
  getItemPropertiesFromEas,
  getPairHalvesFromEas,
  getAttestationsFromEas,
  EasClient,
  easName,
  withExcludeRevokedFilter,
  GET_SEEDS_LEAN,
  modelSchemaDefinition,
  seedSchemaUid,
  SEED_REF_FILTER,
} from '@seedprotocol/eas'
import type { AttestationLike } from '../types.js'
import type { QueryDataSource, SeedListFilter } from './types.js'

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
      opts: { limit: number; skip: number } & SeedListFilter,
    ): Promise<AttestationLike[]> {
      return (await getSeedsBySchemaName(schemaName, opts.limit, opts.skip, {
        uidPrefix: opts.uidPrefix,
        attesters: opts.attesters,
      })) as AttestationLike[]
    },

    async listSeedsBySchemaNameForMonth(
      schemaName: string,
      year: number,
      month: number,
    ): Promise<AttestationLike[]> {
      const { startTs, endTs } = monthBoundsUnix(year, month)
      const where = withExcludeRevokedFilter({
        AND: [
          // The model's schema by UID, not by name (ADR 0035), and refUID zero: a same-named
          // relation property shares the UID but always has a refUID.
          { schemaId: { equals: seedSchemaUid(modelSchemaDefinition(schemaName)) } },
          SEED_REF_FILTER,
          {
            timeCreated: { gte: startTs, lt: endTs },
          },
        ],
      })

      const easClient = EasClient.getEasClient()
      const { itemSeeds } = await easClient.request(GET_SEEDS_LEAN, {
        where,
        take: 1000,
        skip: 0,
      })
      // Every seed is of `schemaName`; the lean query doesn't select it.
      return (itemSeeds ?? []).map((seed) => ({
        ...seed,
        schema: { schemaNames: [{ name: easName(schemaName) }] },
      })) as AttestationLike[]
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

