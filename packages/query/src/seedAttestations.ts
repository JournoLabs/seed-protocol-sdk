import { attestedFieldValue, recordFieldValue, type RecordField } from '@seedprotocol/eas/lite'
import { parseEasPropertyMetadata } from './parseEasPropertyMetadata.js'
import type { AttestationLike, SeedRecord } from './types.js'

/** One property attestation of a seed's head Version, as attested: EAS field name, type and value. */
export type SeedPropertyAttestation = {
  readonly attestationUid: string
  /** The one-field EAS schema the attestation uses (`<easType> <easName>`). */
  readonly schemaUid: string
  /** EAS field name, e.g. `title`, `author_identity_id`. */
  readonly easName: string
  /** EAS field type, e.g. `string`, `bytes32`, `bytes32[]`, `bool`, `uint256`. */
  readonly easType: string
  /**
   * The value: a decimal string for integer types (ADR 0010), a boolean for `bool`, a string array
   * for array types, otherwise the attested string.
   */
  readonly value: string | boolean | readonly string[]
  /** Whether the value names other seeds by uid (the rule assembly uses for relations). */
  readonly isRelation: boolean
  readonly attester?: string
  readonly timeCreated: number
  /** EAS `time`, when the source gives it. */
  readonly time?: number
}

/**
 * Which of several property attestations a key holds (SPEC.md "The attestation a key holds"): the
 * least `timeCreated`, then `time`, then uid.
 */
export function byHoldOrder(a: SeedPropertyAttestation, b: SeedPropertyAttestation): number {
  return (
    a.timeCreated - b.timeCreated ||
    (a.time ?? 0) - (b.time ?? 0) ||
    a.attestationUid.toLowerCase().localeCompare(b.attestationUid.toLowerCase())
  )
}

/**
 * Whether a record key holds `a` rather than `b` when both could fill it: the same field name under
 * two schemas, or two fields sharing a key (SPEC.md "The attestation a key holds"). The least
 * `timeCreated`, then `time`, then uid; a missing `time` counts as 0.
 */
export function holdsBefore(
  a: Pick<AttestationLike, 'id' | 'timeCreated' | 'time'>,
  b: Pick<AttestationLike, 'id' | 'timeCreated' | 'time'>,
): boolean {
  return (
    (a.timeCreated - b.timeCreated ||
      (a.time ?? 0) - (b.time ?? 0) ||
      a.id.toLowerCase().localeCompare(b.id.toLowerCase())) < 0
  )
}

/** One of a seed's Versions. */
export type SeedVersionAttestation = {
  readonly attestationUid: string
  readonly attester?: string
  readonly timeCreated: number
}

/** A seed's assembled record, the property attestations it was assembled from, and its Versions. */
export type SeedAttestations = {
  /** Assembled with `relations: 'uids'` and no storage hydration. */
  readonly record: SeedRecord
  readonly properties: readonly SeedPropertyAttestation[]
  /**
   * The seed attester's live Versions up to the record's Version, oldest first; the last is
   * `record.versionUid`. Revoked Versions are left out.
   */
  readonly versions: readonly SeedVersionAttestation[]
}

const sameAddress = (a: string | undefined, b: string | undefined): boolean =>
  (a ?? '').toLowerCase() === (b ?? '').toLowerCase()

/** `record`'s Versions from `versions` (any seeds, revoked ones included), as SeedAttestations.versions. */
export function versionHistory(
  record: SeedRecord,
  seed: AttestationLike | undefined,
  versions: readonly AttestationLike[],
): SeedVersionAttestation[] {
  const seedUid = record.seedUid.toLowerCase()
  const live = versions.filter(
    (v) => v.refUID.toLowerCase() === seedUid && v.revoked !== true && sameAddress(v.attester, seed?.attester),
  )
  const head = live.find((v) => v.id.toLowerCase() === record.versionUid.toLowerCase())
  if (!head) return []
  return [
    ...live
      .filter((v) => v !== head && v.timeCreated <= head.timeCreated)
      .sort((a, b) => a.timeCreated - b.timeCreated || a.id.localeCompare(b.id)),
    head,
  ].map((v) => ({ attestationUid: v.id, attester: v.attester, timeCreated: v.timeCreated }))
}

/**
 * The property attestation as attested, or null when it can't be read or is a removed value
 * (ADR 0021), which assembly leaves out of the record too.
 */
export function toSeedPropertyAttestation(property: AttestationLike): SeedPropertyAttestation | null {
  const parsed = parseEasPropertyMetadata(property.decodedDataJson)
  if (!parsed.ok) return null
  const { name, type, value: raw } = parsed.metadata
  if (!name || !type) return null
  const field = attestedFieldValue(name, type, raw)
  if (!field) return null
  const attestation: SeedPropertyAttestation = {
    attestationUid: property.id,
    schemaUid: property.schemaId,
    easName: name,
    easType: type,
    value: field.value,
    isRelation: field.isRelation,
    attester: property.attester,
    timeCreated: property.timeCreated,
    ...(typeof property.time === 'number' && { time: property.time }),
  }
  recordFields.set(attestation, recordFieldValue(name, type, raw))
  return attestation
}

/**
 * The value a record holds for each attestation made by {@link toSeedPropertyAttestation}, read from
 * the raw attested value as assembly reads it. `value` alone can't give it back: a `bool[]` is
 * `['true', 'false']` there and `[true,false]` in a record.
 */
const recordFields = new WeakMap<SeedPropertyAttestation, RecordField | null>()

/** The record field of `property`, as assembly makes it from the attested value. */
export function recordFieldOf(property: SeedPropertyAttestation): RecordField | null {
  return recordFields.has(property)
    ? recordFields.get(property)!
    : recordFieldValue(property.easName, property.easType, property.value)
}
