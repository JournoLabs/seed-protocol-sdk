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
  row: IndexerRow
  key: string
  problems: string[]
  /** Whether a value shown rests on this attestation: those are checked for revocation and on chain. */
  shown: boolean
}

export class Ledger {
  readonly entries = new Map<string, Entry>()

  add(row: IndexerRow, key: string): Entry {
    const uid = lower(row.id)
    let entry = this.entries.get(uid)
    if (!entry) {
      entry = { row, key, problems: rowProblems(row), shown: false }
      this.entries.set(uid, entry)
    }
    return entry
  }

  show(row: IndexerRow, key: string): void {
    const entry = this.add(row, key)
    if (!entry.shown) entry.key = key
    entry.shown = true
  }

  /** Why `row` can't be relied on; undefined when it matches its uid. */
  problem(row: IndexerRow): string | undefined {
    const [first] = this.add(row, 'attestation').problems
    return first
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
  /** Why some or all of the shown attestations weren't read on chain. */
  unavailable?: string
}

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
  const result: OnChainResult = { mismatches: new Map(), revoked: new Set() }
  const unavailable = await chain.unavailable()
  if (unavailable) return { ...result, unavailable }
  await Promise.all(
    [...ledger.entries]
      .filter(([, entry]) => entry.shown)
      .map(async ([uid, { row }]) => {
        try {
          const found = await chain.read(uid)
          if (!found) {
            result.mismatches.set(uid, 'the EAS contract has no such attestation')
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
  const items: VerifyItem[] = [...ledger.entries].map(([uid, { row, key, problems }]) => {
    const mismatch = onChain?.mismatches.get(uid)
    const found = mismatch ? [...problems, mismatch] : problems
    return found.length > 0
      ? { key, uid: row.id, status: 'failed', detail: found.join('; ') }
      : { key, uid: row.id, status: 'passed' }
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
