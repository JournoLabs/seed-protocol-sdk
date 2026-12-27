import { publicListRelationPropertyKey } from '@seedprotocol/eas/lite'

export { publicListRelationPropertyKey }

/**
 * Removes keys that are storage aliases for the same list relation as `publicKey`
 * (e.g. delete `authorIdentityIds` when `authors` is the canonical field).
 */
export function stripListRelationStorageAliasesForPublicKey(
  item: Record<string, unknown>,
  publicKey: string,
): void {
  for (const k of Object.keys(item)) {
    if (k === publicKey) continue
    if (publicListRelationPropertyKey(k) === publicKey) {
      delete item[k]
    }
  }
}

/** If value is a JSON array string from legacy assembly, parse to string[]. */
export function tryCoerceJsonStringArray(value: unknown): unknown {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string') return value
  const s = value.trim()
  if (!s.startsWith('[')) return value
  try {
    const parsed = JSON.parse(s) as unknown
    if (Array.isArray(parsed)) return parsed
  } catch {
    // keep original
  }
  return value
}
