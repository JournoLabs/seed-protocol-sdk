import { eq } from 'drizzle-orm'
import { appState } from '@/seedSchema'
import type { BaseDb } from '@/db/Db/BaseDb'
import { normalizeAddressConfig, type NormalizedAddressConfig } from '@/helpers/addresses'

type AppDb = NonNullable<ReturnType<typeof BaseDb.getAppDb>>

/** The app_state row that holds the owned and watched addresses. */
const ADDRESSES_KEY = 'addresses'

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []

/** Reads `{ owned, watched }` or the older plain list of owned addresses. Anything else is no addresses. */
function parseStoredAddresses(value: string | null | undefined): NormalizedAddressConfig {
  let parsed: unknown
  try {
    parsed = JSON.parse(value || 'null')
  } catch {
    parsed = null
  }
  if (Array.isArray(parsed)) return normalizeAddressConfig(strings(parsed))
  const { owned, watched } = (parsed ?? {}) as { owned?: unknown; watched?: unknown }
  return normalizeAddressConfig({ owned: strings(owned), watched: strings(watched) })
}

/** The addresses saved in app_state; empty lists when there are none or the value can't be read. */
export async function readStoredAddresses(appDb: AppDb): Promise<NormalizedAddressConfig> {
  const rows = await appDb.select().from(appState).where(eq(appState.key, ADDRESSES_KEY)).limit(1)
  return parseStoredAddresses(rows[0]?.value)
}

/** Saves the addresses in app_state, replacing the stored ones. */
export async function writeStoredAddresses(
  appDb: AppDb,
  { owned, watched }: NormalizedAddressConfig,
): Promise<void> {
  const value = JSON.stringify({ owned, watched })
  await appDb
    .insert(appState)
    .values({ key: ADDRESSES_KEY, value })
    .onConflictDoUpdate({ target: appState.key, set: { value } })
}
