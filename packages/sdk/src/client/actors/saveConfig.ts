import { BaseDb } from '@/db/Db/BaseDb'
import { ClientManagerContext } from '@/types'
import { appState } from '@/seedSchema'
import debug                    from 'debug'
import { normalizeAddressConfig, normalizeAddressList } from '@/helpers/addresses'
import { eq } from 'drizzle-orm'
import { loadLocalDbChain } from '@/helpers/localDbChain'
import { withSeedDbLock } from '@/helpers/tabLocks'
import { isLeaderTab } from '@/helpers/tabCoordinator'
import { announceAddressesPersisted } from '@/client/addressesPersisted'

const logger = debug('seedSdk:client:actors:saveConfig')

let warnedKeptStoredAddresses = false

/** Test hook: let the "kept stored addresses" warning fire again. */
export function resetKeptStoredAddressesWarning(): void {
  warnedKeptStoredAddresses = false
}

/**
 * Saves the addresses passed to init.
 *
 * - No `addresses` option (`addressesProvided: false`): stored addresses are kept, with a
 *   one-time warning when there are any, since a forgotten option would otherwise act on
 *   an earlier session's wallet.
 * - `addresses: []`: hosts pass this before a wallet connects. In the first (leader) tab it
 *   clears stored addresses, so drafts made before the wallet reconnects stay editable. A tab
 *   opened while another is running (`keepStoredWhenEmpty`) keeps them instead: they're the
 *   other tab's connected wallet, which EAS sync, downloads and publishing read. See
 *   docs/MULTI_TAB.md.
 */
export async function persistInitAddresses(
  appDb: NonNullable<ReturnType<typeof BaseDb.getAppDb>>,
  {
    addresses,
    addressesProvided,
    ownedAddresses,
    watchedAddresses,
  }: Pick<ClientManagerContext, 'addresses' | 'addressesProvided' | 'ownedAddresses' | 'watchedAddresses'>,
  { keepStoredWhenEmpty }: { keepStoredWhenEmpty: boolean },
): Promise<void> {
  if (addressesProvided === false) {
    if (!warnedKeptStoredAddresses) {
      const rows = await appDb.select().from(appState).where(eq(appState.key, 'addresses')).limit(1)
      const stored = rows[0]?.value ? normalizeAddressConfig(JSON.parse(rows[0].value)) : undefined
      if (stored && (stored.owned.length > 0 || stored.watched.length > 0)) {
        warnedKeptStoredAddresses = true
        console.warn(
          `[seed] client.init was called without \`addresses\`, so the stored addresses are kept ` +
            `(${stored.owned.length} owned, ${stored.watched.length} watched). Pass \`addresses: []\` to clear them.`,
        )
      }
    }
    return
  }
  const owned = normalizeAddressList(ownedAddresses ?? addresses ?? [])
  const watched = normalizeAddressList(watchedAddresses ?? [])
  if (owned.length === 0 && watched.length === 0 && keepStoredWhenEmpty) return

  const value = JSON.stringify({ owned, watched })
  await appDb
    .insert(appState)
    .values({ key: 'addresses', value })
    .onConflictDoUpdate({ target: appState.key, set: { value } })
  // Same event setAddresses emits, so listeners (e.g. React's session context) also see the
  // addresses init saved. Their sync is init's startup sync, which reads them from the DB.
  announceAddressesPersisted({ owned, watched })
}

/**
 * Init step: saves the init addresses in app_state, and checks the database's chain against the
 * configured one. The rest of the config lives in the client context only.
 */
export async function saveConfig(context: ClientManagerContext): Promise<void> {
  logger('saveConfig starting')

  const _saveConfig = async (): Promise<void> => {
    try {
      const appDb = BaseDb.getAppDb()

      if (!appDb) {
        throw new Error('App DB not found')
      }

      await persistInitAddresses(appDb, context, { keepStoredWhenEmpty: !isLeaderTab() })

      // Throws when the DB holds attestations from a different chain than the one configured.
      await loadLocalDbChain()
    } catch (error: any) {
      logger('[internal/actors] [saveConfig] Error saving config:', error)
      throw error
    }
  }

  // Init writes run one tab at a time (docs/MULTI_TAB.md).
  await withSeedDbLock('init', context.filesDir, _saveConfig)
  logger('[internal/actors] [saveConfig] saveConfig success')
}
