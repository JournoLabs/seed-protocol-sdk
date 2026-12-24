import { appState } from '@/seedSchema'
import type { BaseDb } from '@/db/Db/BaseDb'
import type { NormalizedAddressConfig } from '@/helpers/addresses'

type AppDb = NonNullable<ReturnType<typeof BaseDb.getAppDb>>

/** The app_state row that holds the owned and watched addresses. */
const ADDRESSES_KEY = 'addresses'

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
