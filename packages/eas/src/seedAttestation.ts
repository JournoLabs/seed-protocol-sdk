import { ZERO_BYTES32 } from './constants.js'

/**
 * Where-filter for seeds. A seed is an attestation under its model's schema UID with refUID zero.
 * A single Relation, Image, File or Html property can share that UID (`bytes32 author` for both an
 * Author seed and an `author` property, ADR 0008 §3), but every publish path attests a property
 * with its Version as refUID, never zero.
 */
export const SEED_REF_FILTER = { refUID: { equals: ZERO_BYTES32 } } as const

/** Whether `attestation` is a seed by refUID ({@link SEED_REF_FILTER}). No refUID counts as not a seed. */
export const isSeedAttestation = (attestation: { refUID?: string | null }): boolean =>
  typeof attestation.refUID === 'string' && /^0x0+$/i.test(attestation.refUID)
