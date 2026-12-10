import { hexToBytes } from '@noble/hashes/utils.js'
import { checksumAddresses } from './utils.js'
import { CLAIM_ASK_SCHEMA_UID, CLAIM_SCHEMA_UID } from './constants.js'
import { keccak256Hex } from './keccak.js'
import { decodeBytes32Fields, fetchAttestationsMatching } from './attestationLists.js'
import type { PairHalfAttestation } from './pairs.js'

/** The data of a claim Ask ({@link CLAIM_ASK_SCHEMA_DEF}): the one-off key's address, lowercase. */
export type ClaimAskData = { key: string }

/** The data of a Claim ({@link CLAIM_SCHEMA_DEF}). `keySignature` is lowercase hex, `'0x'` when empty. */
export type ClaimData = { identity: string; keySignature: string }

const BYTES32 = /^0x[0-9a-f]{64}$/
const ADDRESS = /^0x[0-9a-f]{40}$/
const HEX = /^0x(?:[0-9a-f]{2})*$/

/**
 * Attestations of `schemaUids` with one of `refUIDs` as refUID, by one of `attesters`, or with one
 * of `ids` as uid; revoked ones included, newest first, each once. Values that aren't uids or
 * addresses are ignored; with none left, no request is made.
 */
export async function getAttestationsFromEas({
  schemaUids,
  refUIDs = [],
  attesters = [],
  ids = [],
}: {
  schemaUids: readonly string[]
  refUIDs?: readonly string[]
  attesters?: readonly string[]
  ids?: readonly string[]
}): Promise<PairHalfAttestation[]> {
  const uids = (values: readonly string[]) =>
    [...new Set(values.map((value) => value.trim().toLowerCase()).filter((value) => BYTES32.test(value)))].sort()
  return fetchAttestationsMatching('getAttestationsFromEas', schemaUids, {
    refUID: uids(refUIDs),
    attester: [...new Set(checksumAddresses([...attesters]))].sort(),
    id: uids(ids),
  })
}

/** Fields of EAS `decodedDataJson` by name, or null when it isn't a list of fields. */
function decodedFields(decodedDataJson: string): Map<string, unknown> | null {
  let fields: unknown
  try {
    fields = JSON.parse(decodedDataJson)
  } catch {
    return null
  }
  if (!Array.isArray(fields)) return null
  const out = new Map<string, unknown>()
  for (const field of fields as { name?: unknown; value?: { value?: unknown } }[]) {
    if (typeof field?.name === 'string') out.set(field.name, field.value?.value)
  }
  return out
}

/** The fields of a claim Ask, or null when its data isn't an Ask's. */
export function decodeClaimAsk(att: Pick<PairHalfAttestation, 'schemaId' | 'decodedDataJson'>): ClaimAskData | null {
  if (att.schemaId.toLowerCase() !== CLAIM_ASK_SCHEMA_UID) return null
  const key = decodedFields(att.decodedDataJson)?.get('key')
  if (typeof key !== 'string' || !ADDRESS.test(key.toLowerCase())) return null
  return { key: key.toLowerCase() }
}

/** The fields of a Claim, or null when its data isn't a Claim's. */
export function decodeClaim(att: Pick<PairHalfAttestation, 'schemaId' | 'decodedDataJson'>): ClaimData | null {
  if (att.schemaId.toLowerCase() !== CLAIM_SCHEMA_UID) return null
  const identity = decodeBytes32Fields(att.decodedDataJson, ['identity'] as const)?.identity
  const signature = decodedFields(att.decodedDataJson)?.get('key_signature')
  if (!identity || typeof signature !== 'string' || !HEX.test(signature.toLowerCase())) return null
  return { identity, keySignature: signature.toLowerCase() }
}

/**
 * What the Ask's key signs for a Claim: keccak256 of the packed Ask uid (32 bytes), identity uid
 * (32 bytes) and the Claim's attester (20 bytes). The key signs it as an EIP-191 personal message
 * of these 32 raw bytes. Naming the attester stops a Claim copied from the mempool being reused
 * by another wallet.
 */
export function claimKeyDigest({ askUid, identityUid, attester }: { askUid: string; identityUid: string; attester: string }): `0x${string}` {
  const ask = askUid.trim().toLowerCase()
  const identity = identityUid.trim().toLowerCase()
  const account = attester.trim().toLowerCase()
  if (!BYTES32.test(ask)) throw new Error(`claimKeyDigest: askUid must be a 32-byte uid, got ${JSON.stringify(askUid)}`)
  if (!BYTES32.test(identity)) throw new Error(`claimKeyDigest: identityUid must be a 32-byte uid, got ${JSON.stringify(identityUid)}`)
  if (!ADDRESS.test(account)) throw new Error(`claimKeyDigest: attester must be an address, got ${JSON.stringify(attester)}`)
  return `0x${keccak256Hex(hexToBytes(ask.slice(2) + identity.slice(2) + account.slice(2)))}`
}
