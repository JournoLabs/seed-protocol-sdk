import { keccak_256 } from '@noble/hashes/sha3.js'
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js'

/** The fields of an EAS attestation that its uid is a hash of. Hex strings are `0x`-prefixed. */
export interface AttestationUidInput {
  schema: string
  recipient: string
  attester: string
  /** The attestation's `time` in unix seconds, not the indexer's `timeCreated`. */
  time: number
  /** Unix seconds; 0 when the attestation doesn't expire. */
  expirationTime: number
  revocable: boolean
  refUID: string
  data: string
}

/** The bytes of a `0x` hex string; `size` requires that many. */
function bytes(name: string, hex: string, size?: number): Uint8Array {
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(hex) || (size !== undefined && hex.length !== 2 + size * 2)) {
    throw new Error(`${name}: expected ${size === undefined ? '' : `${size} bytes of `}0x hex, got "${hex}"`)
  }
  return hexToBytes(hex.slice(2))
}

/** 8 bytes, big-endian. */
function uint64(name: string, value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name}: expected a uint64, got ${value}`)
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, BigInt(value))
  return out
}

const bool = (value: boolean): Uint8Array => Uint8Array.of(value ? 1 : 0)

const hash = (...parts: Uint8Array[]): `0x${string}` => `0x${bytesToHex(keccak_256(concatBytes(...parts)))}`

/** 4 bytes, big-endian. */
function uint32(name: string, value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error(`${name}: expected a uint32, got ${value}`)
  }
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value)
  return out
}

/**
 * The uid the EAS contract gives an attestation:
 * `keccak256(abi.encodePacked(schema, recipient, attester, time, expirationTime, revocable, refUID,
 * data, bump))`, lowercase. `bump` is the collision counter, which is 0 unless the same attestation
 * is made twice in one block. Throws on a field of the wrong size.
 */
export function attestationUid(row: AttestationUidInput, bump = 0): `0x${string}` {
  return hash(
    bytes('schema', row.schema, 32),
    bytes('recipient', row.recipient, 20),
    bytes('attester', row.attester, 20),
    uint64('time', row.time),
    uint64('expirationTime', row.expirationTime),
    bool(row.revocable),
    bytes('refUID', row.refUID, 32),
    bytes('data', row.data),
    uint32('bump', bump),
  )
}

/**
 * The uid the SchemaRegistry gives a schema:
 * `keccak256(abi.encodePacked(definition, resolver, revocable))`, lowercase.
 */
export function schemaUid(definition: string, resolver: string, revocable: boolean): `0x${string}` {
  return hash(utf8ToBytes(definition), bytes('resolver', resolver, 20), bool(revocable))
}
