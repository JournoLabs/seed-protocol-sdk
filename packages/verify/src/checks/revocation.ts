/** Whether the Seed, the Version or an attestation behind a shown value is revoked now. */
import type { VerifyCheck, VerifyItem } from '../types.js'
import { type Ledger, type OnChainResult, worstStatus } from './attestations.js'

export function revocationCheck(ledger: Ledger, onChain: OnChainResult | undefined): VerifyCheck {
  const items: VerifyItem[] = [...ledger.entries]
    .filter(([, entry]) => entry.shown)
    .map(([uid, { row, key }]) => {
      const revoked = row.revoked || row.revocationTime > 0 || onChain?.revoked.has(uid) === true
      return revoked
        ? { key, uid: row.id, status: 'failed', detail: 'revoked' }
        : { key, uid: row.id, status: 'passed' }
    })
  // A revocation either source reports stands, whether or not the other could be read.
  const status = worstStatus([...items.map((item) => item.status), onChain?.unavailable ? 'not_checked' : 'passed'])
  const trusted = !onChain
    ? 'the EAS indexer was trusted for this (no rpcUrl)'
    : onChain.unavailable
      ? `the EAS indexer was trusted for this: ${onChain.unavailable}`
      : 'confirmed on chain'
  const revoked = items.filter((item) => item.status === 'failed').map((item) => item.key)
  const found = revoked.length > 0 ? `revoked: ${revoked.join(', ')}` : 'no revocation found'
  return { status, detail: `${found}; ${trusted}`, items }
}
