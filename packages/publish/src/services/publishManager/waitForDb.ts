import { BaseDb } from '@seedprotocol/sdk'

const RESTORE_DB_POLL_MS = 2_000

export function envMs(name: string, fallback: number): number {
  const raw = typeof process !== 'undefined' ? process.env[name] : undefined
  if (raw == null || raw === '') return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

/** How often to look for the database: `SEED_PUBLISH_RESTORE_POLL_MS`, 2 s by default. */
export function restorePollMs(): number {
  return envMs('SEED_PUBLISH_RESTORE_POLL_MS', RESTORE_DB_POLL_MS)
}

/** Polls with an unref'd timer: a host with no database must still be able to exit. */
export async function waitForDb(maxWaitMs: number, pollMs: number, stopped?: () => boolean): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline && !stopped?.()) {
    try {
      if (BaseDb.isAppDbReady() && BaseDb.getAppDb()) return true
    } catch {
      // Db facade not configured yet
    }
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, pollMs)
      ;(timer as { unref?: () => void }).unref?.()
    })
  }
  return false
}
