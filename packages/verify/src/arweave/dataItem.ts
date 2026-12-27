import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256, sha384 } from '@noble/hashes/sha2.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js'

/** What an ANS-104 data item's signature covers besides its data, and the signature. */
export type DataItemHeader = {
  /** 1 Arweave RSA, 2 ed25519, 3 Ethereum; 0 when the signature and owner lengths match none. */
  signatureType: number
  signature: Uint8Array
  /** The signing public key; for type 3, uncompressed secp256k1 (65 bytes). */
  owner: Uint8Array
  /** 32 bytes, or empty. */
  target: Uint8Array
  /** 32 bytes, or empty. */
  anchor: Uint8Array
  tags: { name: string; value: string }[]
}

const ETHEREUM = 3

export const base64url = (bytes: Uint8Array): string => {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Arweave's deep hash: a byte array is a blob, an array is a list of chunks. */
type Chunk = Uint8Array | Chunk[]

function deepHash(chunk: Chunk): Uint8Array {
  if (Array.isArray(chunk)) {
    return chunk.reduce<Uint8Array>(
      (hash, item) => sha384(concatBytes(hash, deepHash(item))),
      sha384(utf8ToBytes(`list${chunk.length}`)),
    )
  }
  return sha384(concatBytes(sha384(utf8ToBytes(`blob${chunk.length}`)), sha384(chunk)))
}

/** An Avro long: zigzag, then base 128 with the low group first. `n` is a length, never negative. */
function avroLong(n: number): Uint8Array {
  const bytes: number[] = []
  let rest = n * 2
  do {
    const group = rest % 128
    rest = Math.floor(rest / 128)
    bytes.push(rest ? group | 128 : group)
  } while (rest)
  return Uint8Array.from(bytes)
}

/** The tag bytes of a data item, in the given order. No tags is no bytes. */
function serializeTags(tags: DataItemHeader['tags']): Uint8Array {
  if (tags.length === 0) return new Uint8Array(0)
  const prefixed = (text: string): Uint8Array[] => {
    const bytes = utf8ToBytes(text)
    return [avroLong(bytes.length), bytes]
  }
  return concatBytes(
    avroLong(tags.length),
    ...tags.flatMap((tag) => [...prefixed(tag.name), ...prefixed(tag.value)]),
    avroLong(0),
  )
}

/** Whether the type 3 `signature` (r, s, v) over the deep hash `message` was made by `owner`'s key. */
function signedBy(owner: Uint8Array, signature: Uint8Array, message: Uint8Array): boolean {
  if (signature.length !== 65) return false
  const v = signature[64]!
  const recovery = v >= 27 ? v - 27 : v
  if (recovery !== 0 && recovery !== 1) return false
  // EIP-191 personal_sign.
  const digest = keccak_256(concatBytes(utf8ToBytes(`\x19Ethereum Signed Message:\n${message.length}`), message))
  try {
    const key = secp256k1.Signature.fromBytes(signature.subarray(0, 64), 'compact')
      .addRecoveryBit(recovery)
      .recoverPublicKey(digest)
      .toBytes(false)
    return key.length === owner.length && key.every((byte, i) => byte === owner[i])
  } catch {
    // r or s out of range, or no curve point for r.
    return false
  }
}

/**
 * Whether `body` is what the data item `txId` commits to: the id is the SHA-256 of the signature, and
 * the signature covers the owner, target, anchor, tags and body. Nothing in `header` needs to be
 * trusted. Signature types other than 3 are `unsupported`.
 */
export async function checkDataItem(
  txId: string,
  header: DataItemHeader,
  body: Uint8Array,
): Promise<{ ok: true } | { ok: false; reason: string } | { ok: 'unsupported'; reason: string }> {
  const { signatureType, signature, owner, target, anchor, tags } = header
  if (base64url(sha256(signature)) !== txId) {
    return { ok: false, reason: 'the transaction id is not the hash of the signature' }
  }
  if (signatureType === 0) {
    const lengths = `signature ${signature.length} bytes, owner ${owner.length} bytes`
    return { ok: 'unsupported', reason: `unknown signature type (${lengths})` }
  }
  if (signatureType !== ETHEREUM) {
    return { ok: 'unsupported', reason: `signature type ${signatureType} not supported` }
  }
  const message = deepHash([
    utf8ToBytes('dataitem'),
    utf8ToBytes('1'),
    utf8ToBytes(String(ETHEREUM)),
    owner,
    target,
    anchor,
    serializeTags(tags),
    body,
  ])
  return signedBy(owner, signature, message)
    ? { ok: true }
    : { ok: false, reason: 'the signature does not cover this body and header' }
}
