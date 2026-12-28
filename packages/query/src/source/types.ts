import type { PairHalfAttestation } from '@seedprotocol/eas'
import type { HalfDependency } from '../assembleSeeds.js'
import type { AttestationChange, AttestationLike } from '../types.js'

/** Filters on a schema listing, normalized by the query layer (see QueryBySchemaOptions). */
export type SeedListFilter = {
  /** Only seeds whose UID starts with this: `0x` + lowercase hex. */
  uidPrefix?: string
  /** Only seeds attested by one of these: lowercase `0x` + 40 hex, at least one. */
  attesters?: readonly string[]
}

/** Which names a schema listing reads besides `schemaName`. */
export type SeedListNames = {
  /**
   * Names the model had before (ADR 0043), as EAS names. Their seeds are listed with the model's, in
   * one order, each with the name it is attested under.
   */
  earlierNames?: readonly string[]
}

/**
 * Pluggable backend for Seed / Version / property attestation reads.
 * Remote uses EAS GraphQL; local (SDK) maps SQLite rows into the same shape.
 */
export type QueryDataSource = {
  readonly kind: 'remote' | 'local'

  /**
   * The seed, or null when the source doesn't have it or it is revoked. A local source also returns
   * a seed deleted on this device: a delete hides a seed from the listings, not from reads by uid.
   */
  getSeedByUid(seedUid: string): Promise<AttestationLike | null>

  /**
   * Seeds of the schema, newest first, revoked ones left out. `limit` and `skip` apply after the
   * filters. A local source also leaves out seeds deleted on this device.
   */
  listSeedsBySchemaName(
    schemaName: string,
    opts: { limit: number; skip: number } & SeedListFilter & SeedListNames,
  ): Promise<AttestationLike[]>

  listSeedsBySchemaNameForMonth(
    schemaName: string,
    year: number,
    month: number,
    opts?: SeedListNames,
  ): Promise<AttestationLike[]>

  getVersionsForSeed(seedUid: string): Promise<AttestationLike[]>

  /**
   * Version attestations of `seedUids`, live ones only. With `includeRevoked`, revoked versions
   * are returned too, marked `revoked: true`, so callers can tell a seed whose versions were all
   * revoked (no published version) from one that never had a version. A source that ignores the
   * option returns live versions only, and such seeds are then treated like seeds with no version.
   */
  getVersionsForSeeds(
    seedUids: string[],
    opts?: { includeRevoked?: boolean },
  ): Promise<AttestationLike[]>

  getPropertiesForVersionUids(versionUids: string[]): Promise<AttestationLike[]>

  /** Like `getSeedByUid`, for many seeds. `getSeed`, `getSeeds` and related seeds are read with it. */
  getSeedsByUids(uids: string[]): Promise<AttestationLike[]>

  /**
   * Optional: attestations created or revoked after `since` (unix seconds) that reference one of
   * `refUIDs`, are one of `ids`, or, with `halves`, are of one of its schemas and by or addressed
   * to one of its addresses (returned with `schemaId`, `attester` and `recipient` set). The query
   * cache uses it to tell which cached seeds and pair answers changed; without it, a cache hit
   * re-assembles everything.
   */
  listChangesSince?(opts: {
    refUIDs: string[]
    ids: string[]
    halves?: HalfDependency
    since: number
  }): Promise<AttestationChange[]>

  /**
   * Optional: pair halves (Inclusion, Staff) of `schemaUids` by one of `attesters` or addressed to
   * one of `recipients`, revoked ones included. Pair reads need it; only the remote source has it.
   */
  listPairHalves?(opts: {
    schemaUids: string[]
    attesters?: string[]
    recipients?: string[]
  }): Promise<PairHalfAttestation[]>

  /**
   * Optional: attestations of `schemaUids` with one of `refUIDs` as refUID, by one of `attesters`,
   * or with one of `ids` as uid, revoked ones included. Claim reads need it; only the remote source
   * has it.
   */
  listAttestations?(opts: {
    schemaUids: string[]
    refUIDs?: string[]
    attesters?: string[]
    ids?: string[]
  }): Promise<PairHalfAttestation[]>

  /**
   * Optional: read html/image bodies from local files instead of Arweave gateway.
   * Return null to fall back to remote hydrate.
   */
  readStorageBody?(ref: {
    propertyName: string
    value: unknown
    localPathHint?: string
  }): Promise<string | null>
}
