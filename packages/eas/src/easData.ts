import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js'
import { checksumAddress } from './utils.js'

/**
 * ABI encoding and decoding of EAS attestation data (ADR 0041).
 *
 * Output matches `SchemaEncoder` from `@ethereum-attestation-service/eas-sdk` 2.10.0 for every
 * input both accept (golden vectors in `__tests__/fixtures/easDataVectors.json`). Where eas-sdk is
 * lenient this follows it: a `bytes32` field given a string that isn't hex is UTF-8 encoded and
 * zero-padded (at most 31 bytes), and integers may be decimal or `0x` strings, safe-integer
 * numbers or bigints. It is stricter in three places: `bool` takes only `true` or `false`, a
 * `string` with an unpaired surrogate is refused, and only these types are supported: `bool`,
 * `address`, `string`, `bytes`, `bytes1`–`bytes32`, `uint8`–`uint256`, `int8`–`int256` (`uint` and
 * `int` mean the 256-bit types), and a one-level dynamic array (`T[]`) of any of them.
 */

export type EasValue = string | bigint | boolean | EasValue[]

/** One field of a schema definition, with its type normalised (`uint` becomes `uint256`). */
export interface EasSchemaField {
  name: string
  type: string
}

/** A value to encode. `name` and `type` must match the schema's field at the same position. */
export interface EasDataField {
  name: string
  type: string
  value: unknown
}

/**
 * A decoded field. Integers are bigints, addresses EIP-55 checksummed, `bytes` and `bytesN`
 * lowercase `0x` hex.
 */
export interface DecodedEasField {
  name: string
  type: string
  value: EasValue
}

/** The `data` of an EAS attestation request. */
export interface AttestationRequestData {
  recipient: string
  data: string
  expirationTime?: bigint
  revocable?: boolean
  refUID?: string
  value?: bigint
}

/** An EAS attestation request: a schema UID and its data. */
export interface AttestationRequest {
  schema: string
  data: AttestationRequestData
}

/** A schema definition that isn't `<type> <name>` pairs, or names a type that doesn't exist. */
export class EasSchemaError extends Error {
  override name = 'EasSchemaError'
}

/** A real ABI type this coder doesn't handle: tuples, nested or fixed-size arrays, `ipfsHash`. */
export class UnsupportedEasTypeError extends EasSchemaError {
  override name = 'UnsupportedEasTypeError'
}

/** A value that can't be encoded as its field's type, or data that can't be decoded. */
export class EasDataError extends Error {
  override name = 'EasDataError'
  constructor(
    message: string,
    /** The schema field the error is about, when there is one. */
    readonly field?: string,
  ) {
    super(message)
  }
}

type Kind =
  | { kind: 'uint' | 'int'; bits: number }
  | { kind: 'bool' | 'address' | 'string' | 'bytes' }
  | { kind: 'fixedBytes'; size: number }
  | { kind: 'array'; of: Kind }

interface ParsedField extends EasSchemaField {
  coder: Kind
}

const NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/

function parseType(type: string): { type: string; coder: Kind } {
  if (type.includes('(')) throw new UnsupportedEasTypeError(`Unsupported EAS type "${type}": tuples aren't supported`)
  if (type === 'ipfsHash') throw new UnsupportedEasTypeError(`Unsupported EAS type "ipfsHash"`)
  if (type.endsWith('[]')) {
    const inner = type.slice(0, -2)
    if (inner.includes('[')) {
      throw new UnsupportedEasTypeError(`Unsupported EAS type "${type}": only one-level dynamic arrays are supported`)
    }
    const parsed = parseType(inner)
    return { type: `${parsed.type}[]`, coder: { kind: 'array', of: parsed.coder } }
  }
  if (/\[\d+\]$/.test(type)) {
    throw new UnsupportedEasTypeError(`Unsupported EAS type "${type}": fixed-size arrays aren't supported`)
  }
  if (type === 'bool' || type === 'address' || type === 'string' || type === 'bytes') {
    return { type, coder: { kind: type } }
  }
  const int = /^(u?int)(\d*)$/.exec(type)
  if (int) {
    const bits = int[2] ? Number(int[2]) : 256
    if (bits >= 8 && bits <= 256 && bits % 8 === 0 && (!int[2] || String(bits) === int[2])) {
      const kind = int[1] === 'uint' ? 'uint' : 'int'
      return { type: `${kind}${bits}`, coder: { kind, bits } }
    }
  }
  const fixed = /^bytes(\d+)$/.exec(type)
  if (fixed) {
    const size = Number(fixed[1])
    if (size >= 1 && size <= 32 && String(size) === fixed[1]) {
      return { type, coder: { kind: 'fixedBytes', size } }
    }
  }
  throw new EasSchemaError(`Invalid EAS type "${type}"`)
}

function parseFields(definition: string): ParsedField[] {
  if (definition.includes('(')) {
    throw new UnsupportedEasTypeError(`Unsupported EAS schema "${definition}": tuples aren't supported`)
  }
  if (definition.trim() === '') return []
  return definition.split(',').map((part) => {
    const words = part.trim().split(/\s+/)
    if (words.length !== 2 || !NAME.test(words[1]!)) {
      throw new EasSchemaError(`Invalid EAS schema "${definition}": expected "<type> <name>", got "${part.trim()}"`)
    }
    const { type, coder } = parseType(words[0]!)
    return { name: words[1]!, type, coder }
  })
}

/** The fields of a schema definition such as `bytes32 seedUid,string name`. */
export function parseEasSchema(definition: string): EasSchemaField[] {
  return parseFields(definition).map(({ name, type }) => ({ name, type }))
}

// ---- encoding ----

const WORD = 64 // hex digits in 32 bytes
const TWO_256 = 1n << 256n
const HEX_BYTES = /^0x(?:[0-9a-fA-F]{2})*$/
const UNPAIRED_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

const isDynamic = (k: Kind): boolean => k.kind === 'string' || k.kind === 'bytes' || k.kind === 'array'
const word = (n: bigint): string => n.toString(16).padStart(WORD, '0')
const padRight = (hex: string): string => hex.padEnd(Math.ceil(hex.length / WORD) * WORD, '0')

function fail(field: string, type: string, reason: string): never {
  throw new EasDataError(`Can't encode ${field} as ${type}: ${reason}`, field)
}

function toUtf8(field: string, type: string, value: string): Uint8Array {
  if (UNPAIRED_SURROGATE.test(value)) fail(field, type, 'the string has an unpaired surrogate')
  return utf8ToBytes(value)
}

function toBytes(field: string, type: string, value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (typeof value === 'string' && HEX_BYTES.test(value)) return hexToBytes(value.slice(2))
  return fail(field, type, `expected 0x hex bytes, got ${describe(value)}`)
}

function toBigInt(field: string, type: string, value: unknown): bigint {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) fail(field, type, `${value} is not an integer`)
    if (!Number.isSafeInteger(value)) fail(field, type, `${value} is above 2^53; pass a bigint or a string`)
    return BigInt(value)
  }
  if (typeof value === 'string') {
    if (value === '') fail(field, type, 'empty string')
    try {
      // As ethers: a leading '-' applies to the rest, so '-0x10' is -16.
      return value[0] === '-' && value[1] !== '-' ? -BigInt(value.slice(1)) : BigInt(value)
    } catch {
      return fail(field, type, `${JSON.stringify(value)} is not an integer`)
    }
  }
  return fail(field, type, `expected an integer, got ${describe(value)}`)
}

function describe(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value)
  if (typeof value === 'bigint') return `${value}n`
  if (Array.isArray(value)) return 'an array'
  return value === null ? 'null' : typeof value === 'object' ? 'an object' : `${typeof value} ${String(value)}`
}

function encodeBytesTail(bytes: Uint8Array): string {
  return word(BigInt(bytes.length)) + padRight(bytesToHex(bytes))
}

function encodeValue(k: Kind, type: string, field: string, value: unknown): string {
  switch (k.kind) {
    case 'uint':
    case 'int': {
      const n = toBigInt(field, type, value)
      const min = k.kind === 'uint' ? 0n : -(1n << BigInt(k.bits - 1))
      const max = k.kind === 'uint' ? (1n << BigInt(k.bits)) - 1n : (1n << BigInt(k.bits - 1)) - 1n
      if (n < min || n > max) fail(field, type, `${n} is out of range`)
      return word(n < 0n ? TWO_256 + n : n)
    }
    case 'bool':
      if (typeof value !== 'boolean') fail(field, type, `expected true or false, got ${describe(value)}`)
      return word(value ? 1n : 0n)
    case 'address': {
      if (typeof value !== 'string' || !/^(0x)?[0-9a-fA-F]{40}$/.test(value)) {
        fail(field, type, `expected a 20-byte hex address, got ${describe(value)}`)
      }
      const withPrefix = value.startsWith('0x') ? value : `0x${value}`
      const hex = withPrefix.slice(2)
      if (/[a-f]/.test(hex) && /[A-F]/.test(hex) && checksumAddress(withPrefix) !== withPrefix) {
        fail(field, type, `${value} has a bad EIP-55 checksum`)
      }
      return hex.toLowerCase().padStart(WORD, '0')
    }
    case 'fixedBytes': {
      const bytes = toBytes(field, type, value)
      if (bytes.length !== k.size) fail(field, type, `expected ${k.size} bytes, got ${bytes.length}`)
      return padRight(bytesToHex(bytes))
    }
    case 'bytes':
      return encodeBytesTail(toBytes(field, type, value))
    case 'string':
      if (typeof value !== 'string') fail(field, type, `expected a string, got ${describe(value)}`)
      return encodeBytesTail(toUtf8(field, type, value))
    case 'array': {
      if (!Array.isArray(value)) fail(field, type, `expected an array, got ${describe(value)}`)
      const innerType = type.slice(0, -2)
      return word(BigInt(value.length)) + encodeTuple(value.map((v) => ({ coder: k.of, type: innerType, field, value: v })))
    }
  }
}

function encodeTuple(items: { coder: Kind; type: string; field: string; value: unknown }[]): string {
  let head = ''
  let tail = ''
  const headBytes = items.length * 32
  for (const item of items) {
    const encoded = encodeValue(item.coder, item.type, item.field, item.value)
    if (isDynamic(item.coder)) {
      head += word(BigInt(headBytes + tail.length / 2))
      tail += encoded
    } else {
      head += encoded
    }
  }
  return head + tail
}

/** A string that isn't hex, as eas-sdk encodes it into `bytes32`: UTF-8, at most 31 bytes, zero-padded. */
function bytes32String(field: string, value: string): Uint8Array {
  const bytes = toUtf8(field, 'bytes32', value)
  if (bytes.length > 31) fail(field, 'bytes32', `a text value must be at most 31 bytes, got ${bytes.length}`)
  const out = new Uint8Array(32)
  out.set(bytes)
  return out
}

/**
 * ABI-encode `fields` for the schema `definition`, as the `data` of an EAS attestation. `fields`
 * must list every schema field in order, with its name and type.
 */
export function encodeEasData(definition: string, fields: readonly EasDataField[]): `0x${string}` {
  const schema = parseFields(definition)
  if (fields.length !== schema.length) {
    throw new EasDataError(`Schema "${definition}" has ${schema.length} fields, got ${fields.length}`)
  }
  const items = schema.map((s, i) => {
    const { name, type, value } = fields[i]!
    if (name !== s.name) {
      throw new EasDataError(`Field ${i} of "${definition}" is ${s.name}, got ${name}`, s.name)
    }
    if (type.replace(/\s/g, '') !== s.type) {
      throw new EasDataError(`Field ${s.name} of "${definition}" is ${s.type}, got ${type}`, s.name)
    }
    const coerced =
      s.type === 'bytes32' && typeof value === 'string' && !HEX_BYTES.test(value) ? bytes32String(s.name, value) : value
    return { coder: s.coder, type: s.type, field: s.name, value: coerced }
  })
  return `0x${encodeTuple(items)}`
}

// ---- decoding ----

class Reader {
  constructor(
    readonly bytes: Uint8Array,
    /** Where this reader's offsets count from (the start of the enclosing tuple). */
    readonly base: number,
    readonly field: string,
  ) {}

  at(base: number, field = this.field): Reader {
    return new Reader(this.bytes, this.base + base, field)
  }

  word(at: number): bigint {
    return BigInt(`0x${bytesToHex(this.slice(at, 32))}`)
  }

  slice(at: number, length: number): Uint8Array {
    const from = this.base + at
    if (from + length > this.bytes.length) {
      this.error(`data ends at byte ${this.bytes.length}, needed ${from + length}`)
    }
    return this.bytes.subarray(from, from + length)
  }

  /** A word read as an offset or a length, which can't be past the end of the data. */
  size(at: number): number {
    const n = this.word(at)
    if (n > BigInt(this.bytes.length)) this.error(`offset or length ${n} is past the end of the data`)
    return Number(n)
  }

  error(reason: string): never {
    throw new EasDataError(`Can't decode ${this.field}: ${reason}`, this.field)
  }
}

/** A static value in the word at `at`, or a dynamic value whose length word is at `at`. */
function decodeValue(k: Kind, r: Reader, at: number): EasValue {
  switch (k.kind) {
    case 'uint':
    case 'int': {
      // As ethers: bits above the type's width are ignored.
      const n = r.word(at) & ((1n << BigInt(k.bits)) - 1n)
      if (k.kind === 'int' && n >> BigInt(k.bits - 1) === 1n) return n - (1n << BigInt(k.bits))
      return n
    }
    case 'bool':
      return r.word(at) !== 0n
    case 'address': {
      const n = r.word(at)
      if (n >> 160n !== 0n) r.error('address word has bits set above 160')
      return checksumAddress(`0x${n.toString(16).padStart(40, '0')}`)
    }
    case 'fixedBytes':
      return `0x${bytesToHex(r.slice(at, k.size))}`
    case 'bytes':
    case 'string': {
      const bytes = r.slice(at + 32, r.size(at))
      if (k.kind === 'bytes') return `0x${bytesToHex(bytes)}`
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        return r.error('string is not valid UTF-8')
      }
    }
    case 'array': {
      const length = r.size(at)
      r.slice(at + 32, length * 32) // every element has a 32-byte head
      return decodeTuple(
        Array.from({ length }, () => ({ coder: k.of, reader: r.at(at + 32) })),
      )
    }
  }
}

/** Each item's reader starts at the tuple; a dynamic item's head is its offset from there. */
function decodeTuple(items: { coder: Kind; reader: Reader }[]): EasValue[] {
  return items.map(({ coder, reader }, i) => {
    const at = i * 32
    return isDynamic(coder) ? decodeValue(coder, reader, reader.size(at)) : decodeValue(coder, reader, at)
  })
}

/** Decode the `data` of an attestation made under the schema `definition`. */
export function decodeEasData(definition: string, data: string): DecodedEasField[] {
  const schema = parseFields(definition)
  if (!HEX_BYTES.test(data)) throw new EasDataError(`Can't decode: expected 0x hex bytes, got ${describe(data)}`)
  const bytes = hexToBytes(data.slice(2))
  const values = decodeTuple(schema.map((s) => ({ coder: s.coder, reader: new Reader(bytes, 0, s.name) })))
  return schema.map((s, i) => ({ name: s.name, type: s.type, value: values[i]! }))
}
