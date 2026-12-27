import {
  ARCHIVE_ANCHOR_SCHEMA_UID,
  isSeedAttestation,
  keepAttestationsFromRefAttester,
  LICENSE_OFFER_SCHEMA_UID,
  pickLatestPropertyAttestationsByRefAndSchema,
  VERSION_SCHEMA_UID,
} from '@seedprotocol/eas/lite'

import { type IndexerRow, type Io, readAttestations, readChildren } from './indexer.js'

/** What EAS held for a seed at one moment; `SeedAtTime` of `@seedprotocol/query`, over indexer rows. */
export type SeedAt = {
  /** The Seed attestation. `revoked` here means revoked by `asOf`. */
  seed: IndexerRow
  /** The seed attester's Versions made by `asOf`, oldest first, revoked ones included. */
  versions: IndexerRow[]
  /** The newest Version live at `asOf`; undefined when there was none, or the Seed was revoked by `asOf`. */
  version?: IndexerRow
  /** Unix seconds. The time given, else the last attestation or revocation on the Version, or the Seed's revocation. */
  asOf: number
  /**
   * The current attestation per property schema on `version` at `asOf`: the newest one live then,
   * else the newest, whose `revoked` is then true (a retraction, ADR 0021).
   * `revoked` here means revoked by `asOf`.
   */
  properties: IndexerRow[]
  /** Every property attestation on `version` from the Version's attester, at any time. */
  allProperties: IndexerRow[]
}

const lower = (hex: string): string => hex.toLowerCase()

const revokedBy = (row: IndexerRow, time: number): boolean => row.revoked && row.revocationTime <= time

/** The rows attested by `parent`'s attester, by the rule sync and query use. */
function fromAttesterOf(parent: IndexerRow, children: IndexerRow[]): IndexerRow[] {
  // The rule matches refUID to the parent's id as written, so both go in lower case.
  return keepAttestationsFromRefAttester(
    children.map((row) => ({ refUID: lower(row.refUID), attester: row.attester, row })),
    [{ id: lower(parent.id), attester: parent.attester }],
  ).map(({ row }) => row)
}

/**
 * Every property attestation on `version` from the Version's attester, at any time.
 * @throws ServiceError when the request fails or its answer is malformed
 */
export async function readProperties(endpoint: string, version: IndexerRow, io: Io): Promise<IndexerRow[]> {
  // Bag anchors and license offers refer to a Version without being properties of it.
  const sidecars = [ARCHIVE_ANCHOR_SCHEMA_UID, LICENSE_OFFER_SCHEMA_UID]
  return fromAttesterOf(version, await readChildren(endpoint, [version.id], version.attester, io)).filter(
    (row) => !sidecars.includes(lower(row.schemaId)),
  )
}

/** The time of the last attestation or revocation among a Version and its properties. */
export const coveredTime = (version: IndexerRow, properties: readonly IndexerRow[]): number =>
  Math.max(version.timeCreated, ...properties.flatMap((p) => [p.timeCreated, p.revoked ? p.revocationTime : 0]))

/**
 * The current attestation per property schema at `time`: the newest one live then, else the newest,
 * whose `revoked` is then true (ADR 0021). `revoked` on the result means revoked by `time`.
 */
export function currentProperties(properties: readonly IndexerRow[], time: number): IndexerRow[] {
  return pickLatestPropertyAttestationsByRefAndSchema(
    properties
      .filter((row) => row.timeCreated <= time)
      .map((row) => ({
        id: row.id,
        time: row.time,
        schemaId: lower(row.schemaId),
        refUID: lower(row.refUID),
        timeCreated: row.timeCreated,
        revoked: revokedBy(row, time),
        row,
      })),
    { ifAllRevoked: 'newestRevoked' },
  ).map(({ row, revoked }) => ({ ...row, revoked }))
}

/**
 * Reads `seedUid` (any case) from EAS as of `asOf` (unix seconds), default the latest state, by the
 * rules of `readSeedAtTime` in `@seedprotocol/query`. Undefined: EAS has no such seed, or it was
 * created after `asOf`. A Seed revoked by `asOf` comes back with no `version` and no properties.
 * The rows are as the indexer gave them; `rowProblems` checks each against its uid.
 * @throws RangeError when `asOf` isn't a finite number
 * @throws ServiceError when a request fails or its answer is malformed
 */
export async function readSeedAt(
  endpoint: string,
  seedUid: string,
  asOf: number | undefined,
  io: Io,
): Promise<SeedAt | undefined> {
  if (asOf !== undefined && !Number.isFinite(asOf)) throw new RangeError(`asOf must be unix seconds, got ${asOf}`)
  const uid = lower(seedUid.trim())
  const [found] = await readAttestations(endpoint, [uid], io)
  if (!found || !isSeedAttestation(found)) return undefined
  const time = asOf ?? Number.POSITIVE_INFINITY
  if (found.timeCreated > time) return undefined
  const seed = { ...found, revoked: revokedBy(found, time) }

  const children = await readChildren(endpoint, [seed.id], seed.attester, io)
  const versions = fromAttesterOf(seed, children)
    .filter((row) => lower(row.schemaId) === VERSION_SCHEMA_UID && row.timeCreated <= time)
    .sort((a, b) => a.timeCreated - b.timeCreated || a.id.localeCompare(b.id))
  // A revoked Seed has no live Version, as a revoked Version isn't live.
  const version = seed.revoked ? undefined : versions.filter((v) => !revokedBy(v, time)).at(-1)
  if (!version) {
    return { seed, versions, asOf: asOf ?? (seed.revoked ? seed.revocationTime : seed.timeCreated), properties: [], allProperties: [] }
  }

  const allProperties = await readProperties(endpoint, version, io)
  const covered = asOf ?? coveredTime(version, allProperties)
  const properties = currentProperties(allProperties, covered)
  return { seed, versions, version, asOf: covered, properties, allProperties }
}
