/** Whether the indexer reports something newer than what the record shows. */
import type { IndexerRow } from '../eas/indexer.js'
import type { CurrencyCheck } from '../types.js'

export type Currency = {
  /** The newest live Version, when it is newer than the one shown. */
  latestVersionUid?: string
  /** Record keys whose value at the latest state differs from the one shown. */
  changed: Set<string>
  /** Whether the shown Version has a property attestation made after `asOf`. */
  patched: boolean
  /** Why some of it couldn't be read. */
  unknown: string[]
}

export const newCurrency = (): Currency => ({ changed: new Set(), patched: false, unknown: [] })

/** The newest live Version when it is another, later one than `shown`; `versions` is oldest first. */
export function newerVersion(versions: readonly IndexerRow[], shown: IndexerRow): IndexerRow | undefined {
  const at = versions.findIndex((version) => version.id === shown.id)
  return versions.slice(at + 1).filter((version) => !version.revoked).at(-1)
}

export function currencyCheck({ latestVersionUid, changed, patched, unknown }: Currency): CurrencyCheck {
  const outdated = latestVersionUid !== undefined || patched || changed.size > 0
  const reasons = [
    latestVersionUid && `a newer Version exists: ${latestVersionUid}`,
    patched && 'the Version has property attestations made after asOf',
    changed.size > 0 && `changed since: ${[...changed].join(', ')}`,
    ...unknown,
  ].filter(Boolean)
  return {
    status: outdated ? 'failed' : unknown.length > 0 ? 'not_checked' : 'passed',
    detail: reasons.join('; ') || 'the EAS indexer reports nothing newer',
    ...(latestVersionUid ? { latestVersionUid } : {}),
    ...(changed.size > 0 ? { changed: [...changed] } : {}),
  }
}
