/**
 * L2 gas for Seed `multiPublish` / EAS attestations: a quote, not `eth_estimateGas`.
 *
 * Fitted to 100 publishes on OP Sepolia (2026-08-31 to 2026-11-16), each one UserOp through
 * EntryPoint v0.6: 225,148 + 380,362 per new seed with its version + 216,383 per other attestation.
 * The estimate is within 16% of the gas each of them used. Publishes sent without a UserOp used 9
 * to 17% less than it says.
 */
export const PUBLISH_GAS_HEURISTICS = {
  /** Per transaction, the smart account's validation and EntryPoint's overhead included. */
  BASE: 225_000n,
  /** Every measured publish made as many versions as seeds, so the 380,000 is split evenly. */
  NEW_SEED: 190_000n,
  NEW_VERSION: 190_000n,
  /** One property attestation, whose data EAS stores. */
  ATTESTATION: 216_000n,
  /** Revoking one attestation of a retracted property (ADR 0021): EAS sets its revocation time. Not measured. */
  REVOCATION: 35_000n,
} as const

export function heuristicPublishGas(work: {
  newSeedCount: number
  newVersionCount: number
  attestationCount: number
  revocationCount?: number
}): bigint {
  return (
    PUBLISH_GAS_HEURISTICS.BASE +
    PUBLISH_GAS_HEURISTICS.NEW_SEED * BigInt(work.newSeedCount) +
    PUBLISH_GAS_HEURISTICS.NEW_VERSION * BigInt(work.newVersionCount) +
    PUBLISH_GAS_HEURISTICS.ATTESTATION * BigInt(work.attestationCount) +
    PUBLISH_GAS_HEURISTICS.REVOCATION * BigInt(work.revocationCount ?? 0)
  )
}
