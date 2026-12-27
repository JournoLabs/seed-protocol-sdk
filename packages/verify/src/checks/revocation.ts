/** Whether the Seed, the Version or an attestation behind a shown value is revoked now. */
import type { VerifyCheck, VerifyItem } from '../types.js'
import { type Ledger, type OnChainResult, worstStatus } from './attestations.js'

const NO_RPC = 'the EAS indexer was trusted for this (no rpcUrl)'

export function revocationCheck(ledger: Ledger, onChain: OnChainResult | undefined): VerifyCheck {
  const items: VerifyItem[] = [...ledger.entries]
    .filter(([, entry]) => entry.shown.size > 0)
    .map(([uid, entry]) => {
      const item = { key: entry.key, uid: [...entry.shown.values()][0]!.id }
      if (entry.revoked || onChain?.revoked.has(uid) === true) return { ...item, status: 'failed', detail: 'revoked' }
      if (!onChain) return { ...item, status: 'not_checked', detail: NO_RPC }
      // The contract doesn't have it yet, so nothing on chain says it isn't revoked.
      return onChain.pending.has(uid)
        ? { ...item, status: 'not_checked', detail: 'not on chain yet (the RPC node may lag)' }
        : { ...item, status: 'passed' }
    })
  // A revocation either source reports stands, whether or not the other could be read.
  const status = worstStatus([...items.map((item) => item.status), onChain?.unavailable ? 'not_checked' : 'passed'])
  const missing = onChain?.unavailable ?? (onChain?.pending.size ? 'some are not on chain yet' : undefined)
  const trusted = !onChain
    ? NO_RPC
    : missing
      ? `the EAS indexer was trusted for this: ${missing}`
      : 'confirmed on chain'
  const revoked = items.filter((item) => item.status === 'failed').map((item) => item.key)
  const found = revoked.length > 0 ? `revoked: ${revoked.join(', ')}` : 'no revocation found'
  return { status, detail: `${found}; ${trusted}`, items }
}
