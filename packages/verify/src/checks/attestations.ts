/**
 * The attestations one seed's result rests on: each row against its uid, the chain links between
 * them and, with an RPC, the same rows on chain.
 */
import type { IndexerRow, Io } from '../eas/indexer.js'
import { rowProblems, ServiceError } from '../eas/indexer.js'
import { type OnChainAttestation, readChainId, readOnChain } from '../eas/rpc.js'
import type { CheckStatus, VerifyCheck, VerifyItem } from '../types.js'

export const lower = (value: string): string => value.toLowerCase()

/** `failed` over `not_checked` over `passed`. */
export function worstStatus(statuses: readonly string[]): CheckStatus {
  if (statuses.includes('failed')) return 'failed'
  return statuses.includes('not_checked') ? 'not_checked' : 'passed'
}

type Entry = {
  key: string
  /** The rows the indexer gave under this uid, by the fields a uid is a hash of. */
  variants: Map<string, { row: IndexerRow; problems: string[] }>
  /** The rows a shown value rests on: those are checked for revocation and on chain. */
  shown: Map<string, IndexerRow>
  /** Whether any row under this uid says it is revoked. */
  revoked: boolean
}

const CONFLICT = 'the indexer gave two different rows under this uid'

const fingerprint = (row: IndexerRow): string =>
  JSON.stringify([
    lower(row.schemaId),
    row.schemaDefinition,
    lower(row.schemaResolver),
    row.schemaRevocable,
    lower(row.recipient),
    lower(row.attester),
    row.time,
    row.expirationTime,
    row.revocable,
    lower(row.refUID),
    lower(row.data),
  ])

export class Ledger {
  readonly entries = new Map<string, Entry>()

  add(row: IndexerRow, key: string): Entry {
    const uid = lower(row.id)
    let entry = this.entries.get(uid)
    if (!entry) this.entries.set(uid, (entry = { key, variants: new Map(), shown: new Map(), revoked: false }))
    const print = fingerprint(row)
    if (!entry.variants.has(print)) entry.variants.set(print, { row, problems: rowProblems(row) })
    entry.revoked ||= row.revoked || row.revocationTime > 0
    return entry
  }

  show(row: IndexerRow, key: string): void {
    const entry = this.add(row, key)
    if (entry.shown.size === 0) entry.key = key
    entry.shown.set(fingerprint(row), row)
  }

  conflicted(uid: string): boolean {
    return (this.entries.get(lower(uid))?.variants.size ?? 0) > 1
  }

  /** Why this row can't be relied on; undefined when it matches its uid and no other row claims it. */
  problem(row: IndexerRow): string | undefined {
    const entry = this.add(row, 'attestation')
    return entry.variants.size > 1 ? CONFLICT : entry.variants.get(fingerprint(row))!.problems[0]
  }
}

/**
 * A uid with two rows vouches for nothing, wherever the second one turned up: items resting on it,
 * or all of them when it is one of `vital`, become `not_checked`. Omitted fields claim nothing.
 */
export function distrustConflicted(
  items: readonly VerifyItem[],
  ledger: Ledger,
  vital: readonly string[],
  relies?: ReadonlyMap<VerifyItem, string[]>,
): void {
  const unreliable = vital.some((uid) => ledger.conflicted(uid))
  for (const item of items) {
    const uids = [...(item.uid ? [item.uid] : []), ...(relies?.get(item) ?? [])]
    if (item.status === 'omitted' || !(unreliable || uids.some((uid) => ledger.conflicted(uid)))) continue
    item.status = 'not_checked'
    item.detail = 'the indexer gave two different rows under one uid'
  }
}

/** One RPC's answers, shared by the seed and its related seeds. */
export type Chain = {
  /** Why nothing can be read on chain, else undefined. */
  unavailable: () => Promise<string | undefined>
  read: (uid: string) => Promise<OnChainAttestation | null>
}

export function openChain(rpcUrl: string, chainId: number, contract: string | undefined, io: Io): Chain {
  let problem: Promise<string | undefined> | undefined
  const reads = new Map<string, Promise<OnChainAttestation | null>>()
  const probe = async (): Promise<string | undefined> => {
    if (!contract) return `no EAS contract is known for chain ${chainId}`
    try {
      const served = await readChainId(rpcUrl, io)
      return served === chainId ? undefined : `rpcUrl serves chain ${served}`
    } catch (error) {
      if (error instanceof ServiceError) return error.message
      throw error
    }
  }
  return {
    unavailable: () => (problem ??= probe()),
    read: (uid) => {
      let read = reads.get(uid)
      if (!read) reads.set(uid, (read = readOnChain(rpcUrl, contract!, uid, io)))
      return read
    },
  }
}

export type OnChainResult = {
  /** By uid: how the indexer's row differs from the contract's attestation. */
  mismatches: Map<string, string>
  /** Uids the contract has revoked. */
  revoked: Set<string>
  /** Uids too recent for the contract's answer of "none" to count. */
  pending: Set<string>
  /** Why some or all of the shown attestations weren't read on chain. */
  unavailable?: string
}

/** How long an RPC node may lag behind the indexer, in seconds. */
const RPC_LAG = 15 * 60

function differences(row: IndexerRow, chain: OnChainAttestation): string[] {
  const pairs: [string, string | number | boolean, string | number | boolean][] = [
    ['schema', lower(row.schemaId), chain.schema],
    ['attester', lower(row.attester), chain.attester],
    ['recipient', lower(row.recipient), chain.recipient],
    ['refUID', lower(row.refUID), chain.refUID],
    ['time', row.time, chain.time],
    ['expirationTime', row.expirationTime, chain.expirationTime],
    ['revocable', row.revocable, chain.revocable],
    ['data', lower(row.data), chain.data],
  ]
  return pairs.filter(([, indexed, onChain]) => indexed !== onChain).map(([name]) => name)
}

export async function confirmOnChain(chain: Chain | undefined, ledger: Ledger): Promise<OnChainResult | undefined> {
  if (!chain) return undefined
  const result: OnChainResult = { mismatches: new Map(), revoked: new Set(), pending: new Set() }
  const unavailable = await chain.unavailable()
  if (unavailable) return { ...result, unavailable }
  const shown = [...ledger.entries].flatMap(([uid, entry]) => [...entry.shown.values()].map((row) => ({ uid, row })))
  await Promise.all(
    shown.map(async ({ uid, row }) => {
      try {
        const found = await chain.read(uid)
        if (!found) {
          if (Math.abs(Date.now() / 1000 - row.time) < RPC_LAG) result.pending.add(uid)
          else result.mismatches.set(uid, 'the EAS contract has no such attestation')
          return
        }
        const differing = differences(row, found)
        if (differing.length > 0) {
          result.mismatches.set(uid, `the indexer and the EAS contract differ in ${differing.join(', ')}`)
        }
        if (found.revocationTime !== 0) result.revoked.add(uid)
      } catch (error) {
        if (!(error instanceof ServiceError)) throw error
        result.unavailable = error.message
      }
    }),
  )
  return result
}

export function attestationsCheck(ledger: Ledger, onChain: OnChainResult | undefined, attester: string): VerifyCheck {
  const items: VerifyItem[] = [...ledger.entries].map(([uid, { key, variants }]) => {
    const rows = [...variants.values()]
    const found = [
      ...(variants.size > 1 ? [CONFLICT] : []),
      ...new Set(rows.flatMap((variant) => variant.problems)),
      ...(onChain?.mismatches.has(uid) ? [onChain.mismatches.get(uid)!] : []),
    ]
    const item = { key, uid: rows[0]!.row.id }
    if (found.length > 0) return { ...item, status: 'failed', detail: found.join('; ') }
    return onChain?.pending.has(uid)
      ? { ...item, status: 'not_checked', detail: 'not on chain yet (the RPC node may lag)' }
      : { ...item, status: 'passed' }
  })
  const status = worstStatus(items.map((item) => item.status))
  const bad = items.filter((item) => item.status === status)
  const unconfirmed = onChain?.unavailable ? `; not confirmed on chain: ${onChain.unavailable}` : ''
  const detail =
    status === 'passed'
      ? `${items.length} attestations match their uids, attested by ${attester}${unconfirmed}`
      : `${bad.map((item) => `${item.key}: ${item.detail}`).join('; ')}${unconfirmed}`
  return { status, detail, items }
}
