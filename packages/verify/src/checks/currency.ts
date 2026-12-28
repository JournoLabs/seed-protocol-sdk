/** Whether the indexer reports something newer than what the record shows. */
import { type IndexerRow, ServiceError } from '../eas/indexer.js'
import { currentProperties } from '../eas/seedAt.js'
import type { CurrencyCheck } from '../types.js'
import type { Ledger } from './attestations.js'
import { equalValues, type Field, fieldsOf, heldLists, type KeysOf, pickField } from './values.js'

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

/** Adds a Version's property rows, each under its field name. */
export function addProperties(ledger: Ledger, rows: readonly IndexerRow[]): void {
  for (const row of rows) ledger.add(row, fieldsOf([row])[0]?.name ?? 'property')
}

/**
 * The properties of the newest Version: `shownRows` when the one shown is the newest, undefined
 * when they couldn't be read.
 */
export async function readLatestRows(
  latest: IndexerRow | undefined,
  shownRows: IndexerRow[],
  read: (version: IndexerRow) => Promise<IndexerRow[]>,
  ledger: Ledger,
  currency: Currency,
): Promise<IndexerRow[] | undefined> {
  if (!latest) return shownRows
  try {
    const rows = await read(latest)
    addProperties(ledger, rows)
    return rows
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error
    currency.unknown.push(error.message)
    return undefined
  }
}

/** Marks the keys whose attested value at the latest state differs from the one shown. */
export function markChanged(
  matched: readonly { key: string; field: Field }[],
  latestRows: readonly IndexerRow[] | undefined,
  currency: Currency,
  keysOf: KeysOf,
): void {
  if (!latestRows) return
  const newest = heldLists(fieldsOf(currentProperties(latestRows, Number.POSITIVE_INFINITY)), keysOf)
  for (const { key, field } of matched) {
    const { listKey } = keysOf(field)
    const now = pickField(newest.filter((f) => f.name === field.name || (listKey && keysOf(f).listKey === listKey)))
    const gone = !now?.record || now.row.revoked
    if (field.record && (gone || !equalValues(field.type, field.record.value, now.record!.value))) {
      currency.changed.add(key)
    }
  }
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
