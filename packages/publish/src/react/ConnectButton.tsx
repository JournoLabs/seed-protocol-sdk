import React, { FC, useCallback, useEffect, useRef } from "react"
import {
  ConnectButton as ConnectButtonThirdweb,
  darkTheme,
  useActiveAccount,
  useActiveWallet,
  useActiveWalletConnectionStatus,
  useIsAutoConnecting,
} from "thirdweb/react"
import {
  connectInApp,
  getClient,
  getWalletsForConnectButton,
  markPublishWalletConnected,
  userChosePublishWalletDisconnect,
} from "../helpers/thirdweb"
import { publishSessionFromThirdwebWallet } from "../helpers/publishSessionFromThirdwebWallet"
import { setPublishWallet, waitUntilSeedInitialized } from "../helpers/publishWalletRegistry"
import { usePublishConfig } from "./PublishConfigContext"
import { getPublishConfig } from "../config"
import type { Account, Wallet } from "thirdweb/wallets"
import type { PublishConfig } from "../config"
import { ensureExecutorModuleInstalled } from "../helpers/ensureExecutorModule"
import { getManagedAccountAdminWallet } from "../helpers/managedAccountAdmin"
import { PublishManager } from "../services/publishManager"
import { endPublishSession } from "./endPublishSession"
import { getPublishThirdwebChain } from '../helpers/thirdwebChain'

function reportWalletSetupWarning(err: unknown) {
  // Expected when managed-wallet autoConnect is still catching up; publish prep retries.
  console.warn("[ConnectButton] Wallet setup / module install skipped:", err)
  getPublishConfig().onWalletSetupWarning?.(err)
}

/**
 * Installs the Seed executor on the **ManagedAccount** (EIP-4337 Router) contract via its
 * `SeedExecutorRouterExtension`. Other accounts, such as the EIP-7702 modular wallet, have no
 * extension, so `ensureExecutorModuleInstalled` skips them.
 */
async function ensureExecutorModulesForConnect(
  modularAccount: Account,
  managedAddress: string | undefined,
  config: PublishConfig,
): Promise<void> {
  if (!config.modularAccountModuleContract) {
    return
  }

  if (config.useModularExecutor) {
    if (!managedAddress) {
      return
    }
    try {
      if (!(await connectInApp('managed', getPublishThirdwebChain(config)))) {
        return
      }
      await ensureExecutorModuleInstalled(managedAddress, () => getManagedAccountAdminWallet(managedAddress), config)
    } catch {
      /* managed wallet session may lag modular connect; publish prep retries module install */
    }
    return
  }

  try {
    await ensureExecutorModuleInstalled(
      modularAccount.address,
      () => getManagedAccountAdminWallet(modularAccount.address),
      config,
    )
  } catch (err) {
    reportWalletSetupWarning(err)
  }
}

const ConnectButton: FC = () => {
  const config = usePublishConfig()
  const thirdwebChain = getPublishThirdwebChain(config)
  const wallet = useActiveWallet()
  const activeAccount = useActiveAccount()
  const connectionStatus = useActiveWalletConnectionStatus()
  const isAutoConnecting = useIsAutoConnecting()
  /** Avoid duplicate setAddresses when onConnect and the reconcile effect both run. */
  const lastSyncedOwnedKey = useRef<string | null>(null)
  /** Counts syncs and disconnects, so a sync can tell that a later one replaced it. */
  const syncRun = useRef(0)
  const prevIsAutoConnecting = useRef(false)
  const reloadAutoConnectRetried = useRef(false)

  /**
   * Thirdweb sometimes finishes autoConnect on full reload with `disconnected` and no wallet
   * (see debug: isAutoConnecting true→false then disconnected). One explicit in-app autoConnect
   * retry recovers without affecting users who chose Disconnect (sessionStorage gate).
   */
  useEffect(() => {
    if (typeof window === "undefined") return
    const prev = prevIsAutoConnecting.current
    prevIsAutoConnecting.current = isAutoConnecting

    let navType: string | undefined
    try {
      navType = (
        performance.getEntriesByType("navigation")[0] as
          | PerformanceNavigationTiming
          | undefined
      )?.type
    } catch {
      navType = undefined
    }
    if (navType !== "reload") return

    if (userChosePublishWalletDisconnect()) return

    if (!prev || isAutoConnecting || connectionStatus !== "disconnected") return
    if (reloadAutoConnectRetried.current) return
    reloadAutoConnectRetried.current = true

    connectInApp(config.useModularExecutor ? 'admin' : 'managed', thirdwebChain).catch(() => {
      /* no session or iframe not ready; Connect UI can still sign in */
    })
  }, [connectionStatus, isAutoConnecting, config.useModularExecutor, thirdwebChain])

  const syncActiveWalletToSeed = useCallback(
    async (activeWallet: Wallet) => {
      const account = activeWallet.getAccount()
      if (!account) {
        return
      }
      const run = ++syncRun.current
      await waitUntilSeedInitialized()
      let managedAddress: string | undefined
      try {
        const session = await publishSessionFromThirdwebWallet(activeWallet, config)
        // Disconnected, or replaced by a later sync, while the lookups ran. Unmounting doesn't count:
        // an app may drop the button once a wallet connects, so ask the wallet too.
        if (!session || run !== syncRun.current || activeWallet.getAccount()?.address !== account.address) {
          return
        }
        const ownedKey = [...(session.ownedAddresses ?? [])].sort().join(",")
        if (lastSyncedOwnedKey.current === ownedKey) {
          return
        }
        // Another wallet took over: publishes started for the previous one stop (their rows stay
        // for it to resume). Not on the first sync, where publishes restored from the DB need this
        // wallet, nor on a re-sync of the same wallet.
        if (lastSyncedOwnedKey.current !== null) {
          PublishManager.stopAll()
        }
        lastSyncedOwnedKey.current = ownedKey
        managedAddress = session.kind === "modular" ? session.publisherAddress : undefined
        await setPublishWallet(session)
      } catch (err) {
        // setPublishWallet only warns when saving the addresses fails, so this is building the session.
        // Let the next sync try again.
        lastSyncedOwnedKey.current = null
        console.warn("[ConnectButton] Failed to register the publish wallet:", err)
        throw err
      }
      await ensureExecutorModulesForConnect(account, managedAddress, config)
    },
    [config],
  )

  /**
   * Thirdweb autoConnect restores the wallet without calling onConnect. Seed addresses live in
   * SQLite (OPFS); after a wipe there is no app_state row until setAddresses runs again.
   */
  useEffect(() => {
    if (isAutoConnecting) {
      return
    }
    if (connectionStatus !== "connected") {
      lastSyncedOwnedKey.current = null
      syncRun.current++
      return
    }
    if (!wallet) {
      return
    }
    syncActiveWalletToSeed(wallet).catch(() => {
      /* logged in syncActiveWalletToSeed */
    })
  }, [
    wallet,
    activeAccount?.address,
    connectionStatus,
    isAutoConnecting,
    syncActiveWalletToSeed,
  ])

  const handleDisconnect = () => {
    void endPublishSession()
  }

  const handleConnect = async (activeWallet: Wallet, _allConnectedWallets: Wallet[]) => {
    const account = activeWallet.getAccount()
    if (!account) return
    markPublishWalletConnected()
    console.log('[ConnectButton] Connected', account.address)
    try {
      await syncActiveWalletToSeed(activeWallet)
    } catch {
      /* syncActiveWalletToSeed logs */
    }
  }

  return (
    <ConnectButtonThirdweb
      client={getClient()}
      wallets={getWalletsForConnectButton(config)}
      autoConnect={true}
      chain={thirdwebChain}
      chains={[ thirdwebChain, ]}
      onConnect={handleConnect}
      onDisconnect={handleDisconnect}
      theme={darkTheme({
        colors: {
          primaryButtonBg: '#1D2939',
          primaryButtonText: '#FFFFFF',
          secondaryButtonHoverBg: '#1D2939',
          connectedButtonBg: '#101828',
          connectedButtonBgHover: '#1D2939',
          borderColor: '#344054',
        },
      })}
    />
  )
}

export default ConnectButton
