import { checksumAddresses } from './utils.js'
import { INCLUSION_SCHEMA_UID, STAFF_SCHEMA_UID } from './constants.js'
import { decodeBytes32Fields, fetchAttestationsMatching } from './attestationLists.js'

/** A half of an Inclusion or Staff pair as EAS lists it. Addresses and uids are lowercase. */
export type PairHalfAttestation = {
  id: string
  schemaId: string
  attester: string
  recipient: string
  refUID: string
  decodedDataJson: string
  timeCreated: number
  revoked: boolean
  /** Unix seconds; 0 when not revoked. */
  revocationTime: number
}

/** The data of an Inclusion half ({@link INCLUSION_SCHEMA_DEF}). `version` is zero on an author half. */
export type InclusionHalfData = { publication: string; post: string; version: string }

/** The data of a Staff half ({@link STAFF_SCHEMA_DEF}). */
export type StaffHalfData = { publication: string; identity: string }

/**
 * Halves of the pair schemas `schemaUids` (Inclusion, Staff) by one of `attesters` or with one of
 * `recipients` as their recipient, revoked ones included, newest first. With both lists, a half
 * matching either is returned. A half's recipient is only an index (anyone can set any
 * recipient), so callers still check who attested each half. Values that aren't addresses are
 * ignored; with none left, no request is made.
 */
export const getPairHalvesFromEas = async ({
  schemaUids,
  attesters = [],
  recipients = [],
}: {
  schemaUids: readonly string[]
  attesters?: readonly string[]
  recipients?: readonly string[]
}): Promise<PairHalfAttestation[]> =>
  fetchAttestationsMatching('getPairHalvesFromEas', schemaUids, {
    attester: [...new Set(checksumAddresses([...attesters]))].sort(),
    recipient: [...new Set(checksumAddresses([...recipients]))].sort(),
  })

/** The fields of an Inclusion half, or null when its data isn't an Inclusion's. */
export function decodeInclusionHalf(half: Pick<PairHalfAttestation, 'schemaId' | 'decodedDataJson'>): InclusionHalfData | null {
  if (half.schemaId.toLowerCase() !== INCLUSION_SCHEMA_UID) return null
  return decodeBytes32Fields(half.decodedDataJson, ['publication', 'post', 'version'] as const)
}

/** The fields of a Staff half, or null when its data isn't a Staff half's. */
export function decodeStaffHalf(half: Pick<PairHalfAttestation, 'schemaId' | 'decodedDataJson'>): StaffHalfData | null {
  if (half.schemaId.toLowerCase() !== STAFF_SCHEMA_UID) return null
  return decodeBytes32Fields(half.decodedDataJson, ['publication', 'identity'] as const)
}
