import { bytes32FromNumberHex, normalizeBytes32Hex } from './easUid.js'
import { decodeEasNumber } from './easValues.js'

/** A field of an attestation's data: its value, or `{ name, type, value }` as the indexer nests it. */
export type DecodedField = {
  name?: string
  value?: unknown
  type?: string
}

/**
 * Values by field name of EAS `decodedDataJson`, or of a list of fields. The indexer nests each
 * value (`{ name, type, signature, value: { name, type, value } }`); a flat `{ name, value }` is
 * read too. Throws when `data` isn't a JSON list.
 */
export function decodedFields(data: string | readonly DecodedField[]): Map<string, unknown> {
  const fields: unknown = typeof data === 'string' ? JSON.parse(data) : data
  if (!Array.isArray(fields)) throw new TypeError('Attestation data is not a list of fields')
  const out = new Map<string, unknown>()
  for (const field of fields as (DecodedField | null)[]) {
    if (!field?.name) continue
    const { value } = field
    // A wide integer is `{ type: 'BigNumber', hex }`, with no `value` of its own.
    out.set(field.name, value && typeof value === 'object' && 'value' in value ? value.value : value)
  }
  return out
}

/** A bytes32 field in lowercase, `''` when it isn't one. */
export function asBytes32(value: unknown): `0x${string}` {
  if (value && typeof value === 'object' && 'hex' in value) {
    return bytes32FromNumberHex(String(value.hex)) as `0x${string}`
  }
  return normalizeBytes32Hex(String(value ?? '')) as `0x${string}`
}

export function asString(value: unknown): string {
  return String(value ?? '')
}

/** A uint64 field as a number, 0 when it isn't numeric. The indexer gives it as a `BigNumber`. */
export function asUint64(value: unknown): number {
  return Math.trunc(Number(decodeEasNumber(value) ?? 0))
}
