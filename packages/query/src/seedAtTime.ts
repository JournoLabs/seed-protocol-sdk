import {
  getItemPropertiesFromEas,
  getItemVersionsFromEas,
  getSeedsByUidsFromEas,
  pickLatestPropertyAttestationsByRefAndSchema,
  type Attestation,
} from '@seedprotocol/eas'
import { initializeQueryPlatform } from './bootstrap.js'

/** What EAS held for a seed at one moment. */
export type SeedAtTime = {
  /** The Seed attestation. `revoked` here means revoked by `asOf`. */
  seed: Attestation
  /** The seed attester's Versions made by `asOf`, oldest first, revoked ones included. */
  versions: Attestation[]
  /** The newest Version live at `asOf`; undefined when there was none, or the Seed was revoked by `asOf`. */
  version?: Attestation
  /** Unix seconds. The time given, else the last attestation or revocation on the Version, or the Seed's revocation. */
  asOf: number
  /**
   * The current attestation per property schema on `version` at `asOf`, by the rule sync uses:
   * the newest one live then, else the newest, whose `revoked` is then true (a retraction, ADR 0021).
   * `revoked` here means revoked by `asOf`.
   */
  properties: Attestation[]
  /** Every attestation on `version` from the Version's attester, at any time. */
  allProperties: Attestation[]
}

const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** Whether `attestation` was revoked by `time` (unix seconds). */
export const revokedBy = (attestation: Attestation, time: number): boolean =>
  attestation.revoked && attestation.revocationTime <= time

/**
 * Reads `seedUid` (any case) from EAS as of `asOf` (unix seconds), default the latest state, by the
 * rule `getSeedAttestations({ asOf })` uses. Undefined: EAS has no such seed, or it was created
 * after `asOf`. A Seed revoked by `asOf` comes back with no `version` and no properties. Starts the query platform as every other read does.
 * @throws RangeError when `asOf` isn't a finite number
 */
export async function readSeedAtTime(seedUid: string, asOf?: number): Promise<SeedAtTime | undefined> {
  if (asOf !== undefined && !Number.isFinite(asOf)) throw new RangeError(`asOf must be unix seconds, got ${asOf}`)
  await initializeQueryPlatform({ source: 'remote' })
  const uid = seedUid.trim().toLowerCase()
  const [found] = await getSeedsByUidsFromEas({ uids: [uid], excludeRevoked: false })
  if (!found || found.id.toLowerCase() !== uid) return undefined
  const time = asOf ?? Number.POSITIVE_INFINITY
  if (found.timeCreated > time) return undefined
  const seed = { ...found, revoked: revokedBy(found, time) }
  const versions = (await getItemVersionsFromEas({ seedUids: [seed.id], excludeRevoked: false }))
    .filter((v) => sameAddress(v.attester, seed.attester) && v.timeCreated <= time)
    .sort((a, b) => a.timeCreated - b.timeCreated || a.id.localeCompare(b.id))
  // A revoked Seed has no live Version, as a revoked Version isn't live.
  const version = seed.revoked ? undefined : versions.filter((v) => !revokedBy(v, time)).at(-1)
  if (!version) {
    return { seed, versions, asOf: asOf ?? (seed.revoked ? seed.revocationTime : seed.timeCreated), properties: [], allProperties: [] }
  }

  // Anyone can attest with any refUID, so only the Version's attester counts.
  const allProperties = (await getItemPropertiesFromEas({ versionUids: [version.id], excludeRevoked: false })).filter(
    (p) => sameAddress(p.attester, version.attester),
  )
  const covered =
    asOf ??
    Math.max(version.timeCreated, ...allProperties.flatMap((p) => [p.timeCreated, p.revoked ? p.revocationTime : 0]))
  const properties = pickLatestPropertyAttestationsByRefAndSchema(
    allProperties.filter((p) => p.timeCreated <= covered).map((p) => ({ ...p, revoked: revokedBy(p, covered) })),
    { ifAllRevoked: 'newestRevoked' },
  )
  return { seed, versions, version, asOf: covered, properties, allProperties }
}
