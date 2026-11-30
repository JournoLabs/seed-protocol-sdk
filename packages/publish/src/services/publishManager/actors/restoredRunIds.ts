/**
 * Run ids of runs started from their rows here and not yet handed to the manager. Restore and a
 * takeover hand such a run over only after it starts, so its attestation step may ask about it
 * first (#89, attestingWallet.ts).
 */
const restoredRunIds = new Set<string>()

export function noteRestoredRunId(publishRunId: string): void {
  restoredRunIds.add(publishRunId)
}

export function isRestoredRunId(publishRunId: string): boolean {
  return restoredRunIds.has(publishRunId)
}

export function forgetRestoredRunId(publishRunId: string | undefined): void {
  if (publishRunId) restoredRunIds.delete(publishRunId)
}
