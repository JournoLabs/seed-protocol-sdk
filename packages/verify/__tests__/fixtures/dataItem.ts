// Signs as `packages/publish/src/helpers/arweave.ts` does, without importing it: deep hash (SHA-384),
// EIP-191 personal sign, v of 27 or 28, id = base64url(SHA-256(signature)).
import { createHash } from 'node:crypto'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { keccak_256 } from '@noble/hashes/sha3.js'

import type { DataItemHeader } from '../../src/arweave/dataItem.js'

export const utf8 = (text: string) => new TextEncoder().encode(text)
export const sha = (algorithm: string, data: Uint8Array) => new Uint8Array(createHash(algorithm).update(data).digest())
export const join = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts))
export const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')

type Chunk = Uint8Array | Chunk[]
function deepHash(data: Chunk): Uint8Array {
  if (Array.isArray(data)) {
    return data.reduce<Uint8Array>(
      (acc, chunk) => sha('sha384', join(acc, deepHash(chunk))),
      sha('sha384', utf8(`list${data.length}`)),
    )
  }
  return sha('sha384', join(sha('sha384', utf8(`blob${data.length}`)), sha('sha384', data)))
}

/** Avro long: zigzag, then base 128, low group first. */
function long(n: number): Uint8Array {
  const out: number[] = []
  let m = n * 2
  do {
    out.push((m % 128) | (m >= 128 ? 128 : 0))
    m = Math.floor(m / 128)
  } while (m)
  return new Uint8Array(out)
}

function avroTags(tags: { name: string; value: string }[]): Uint8Array {
  if (tags.length === 0) return new Uint8Array(0)
  const text = (value: string) => join(long(utf8(value).length), utf8(value))
  return join(long(tags.length), ...tags.flatMap((tag) => [text(tag.name), text(tag.value)]), long(0))
}

export const KEY = new Uint8Array(32).fill(7)
export const OTHER_KEY = new Uint8Array(32).fill(9)

export function dataItem(body: Uint8Array, overrides: Partial<DataItemHeader> = {}, key = KEY) {
  const header: DataItemHeader = {
    signatureType: 3,
    signature: new Uint8Array(0),
    owner: secp256k1.getPublicKey(key, false),
    target: new Uint8Array(0),
    anchor: new Uint8Array(32).fill(1),
    tags: [
      { name: 'Content-SHA-256', value: b64(sha('sha256', body)) },
      { name: 'Content-Type', value: 'text/html' },
      // Lengths that take one, two and three bytes, and a multi-byte character.
      { name: 'Title', value: 'é'.repeat(40) },
      { name: 'Long', value: 'x'.repeat(9000) },
    ],
    ...overrides,
  }
  const message = deepHash([
    utf8('dataitem'),
    utf8('1'),
    utf8('3'),
    header.owner,
    header.target,
    header.anchor,
    avroTags(header.tags),
    body,
  ])
  const digest = keccak_256(join(utf8(`\x19Ethereum Signed Message:\n${message.length}`), message))
  const signed = secp256k1.sign(digest, key, { prehash: false, format: 'recovered' })
  header.signature = join(signed.slice(1), new Uint8Array([27 + signed[0]!]))
  return { txId: b64(sha('sha256', header.signature)), header, body }
}
