import { seedAccountNonce } from './thirdwebNonceSlot'
import { deploySmartAccount, getContract, } from 'thirdweb'
import { getClient } from './publishThirdwebClient'
import { createWallet, Account, inAppWallet, type Wallet, } from 'thirdweb/wallets'
import { useActiveAccount } from 'thirdweb/react'
import { ThirdwebContract, } from 'thirdweb/contract'
import { useEffect, useState, } from 'react'
import type { Chain } from 'thirdweb/chains'
import { type Address, type Hex } from 'viem'
import debug from 'debug'
import {
  getConfigRef,
  getPublishConfig,
  requireManagedAccountFactoryAddress,
  resolveThirdwebWalletOptions,
  type PublishConfig,
} from '../config'
import { MANAGED_ACCOUNT_FACTORY_ADDRESSES } from './constants'
import {
  isContractDeployed,
  pollSmartWalletDeployed as pollDeployed,
} from './chainClient'
import { encodeCreateAccount, readFactoryGetAddress } from './contracts'
import type { PublishWallet } from './seedSigner'
import { getPublishThirdwebChain, isLocalThirdwebChain } from './thirdwebChain'
import { seedPaymaster } from './seedPaymaster'
import { logGas } from './gasLog'
import { clearPublishWallet } from './publishWalletRegistry'

const logger = debug('permaPress:helpers:thirdweb')

/**
 * Custom storage for publish in-app wallets: same prefix for modular (EIP-7702) and managed (EIP-4337).
 * Uses `localStorage` so embedded-wallet session material survives app/tab restarts.
 */
const SEED_IN_APP_SESSION_PREFIX = 'seedProtocol:inAppPublish:'

let _publishInAppWalletStorage: {
  getItem: (key: string) => Promise<string | null>
  setItem: (key: string, value: string) => Promise<void>
  removeItem: (key: string) => Promise<void>
} | null = null

export function getSharedPublishInAppWalletStorage() {
  if (!_publishInAppWalletStorage) {
    _publishInAppWalletStorage = {
      getItem: async (key) => {
        if (typeof window === 'undefined') return null
        return localStorage.getItem(SEED_IN_APP_SESSION_PREFIX + key)
      },
      setItem: async (key, value) => {
        if (typeof window === 'undefined') return
        localStorage.setItem(SEED_IN_APP_SESSION_PREFIX + key, value)
      },
      removeItem: async (key) => {
        if (typeof window === 'undefined') return
        localStorage.removeItem(SEED_IN_APP_SESSION_PREFIX + key)
      },
    }
  }
  return _publishInAppWalletStorage
}

/** Set by {@link disconnectPublishWallet} for the rest of the tab session (survives reload). */
const USER_DISCONNECTED_SESSION_KEY = 'seedProtocol:publish:userChoseWalletDisconnect'

/** Whether the user chose Disconnect in this tab session and hasn't connected since. */
export function userChosePublishWalletDisconnect(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return sessionStorage.getItem(USER_DISCONNECTED_SESSION_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * Clears the flag {@link disconnectPublishWallet} sets. Call it when the user connects a wallet;
 * `ConnectButton` does this in `onConnect`. Until then {@link syncPublishInAppAuthToken} won't
 * restore the in-app session from thirdweb's default key.
 */
export function markPublishWalletConnected(): void {
  if (typeof window === 'undefined') return
  try {
    sessionStorage.removeItem(USER_DISCONNECTED_SESSION_KEY)
  } catch {
    /* private mode */
  }
}

/**
 * Ends the publish wallet session after the user chooses Disconnect: records the choice for the
 * tab session, removes the in-app auth token from both localStorage keys (thirdweb's `logout`
 * removes only the prefixed one) and clears the registered publish wallet. `ConnectButton` calls
 * it from `onDisconnect`. It doesn't stop running publishes; call `PublishManager.stopAll()` for
 * that, as `ConnectButton` does.
 */
export async function disconnectPublishWallet(): Promise<void> {
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.setItem(USER_DISCONNECTED_SESSION_KEY, '1')
    } catch {
      /* private mode */
    }
    // Works before initPublish too: without a client id there is no default key to know of.
    const thirdwebClientId = getConfigRef()?.thirdwebClientId
    if (thirdwebClientId) {
      try {
        const bareKey = `walletToken-${thirdwebClientId}`
        localStorage.removeItem(bareKey)
        localStorage.removeItem(`${SEED_IN_APP_SESSION_PREFIX}${bareKey}`)
      } catch {
        /* private mode */
      }
    }
  }
  await clearPublishWallet()
}

/**
 * Removes the in-app wallet session this package stores: every localStorage key under
 * `seedProtocol:inAppPublish:`, thirdweb's default `walletToken-{clientId}` key that
 * {@link syncPublishInAppAuthToken} mirrors, and the sessionStorage flag
 * {@link disconnectPublishWallet} sets. Also clears the registered publish wallet. The user has to
 * sign in again. Without publish config (no `thirdwebClientId`) the default key is left. thirdweb's own other keys and a wallet connected in thirdweb's React state are
 * left alone; disconnect that wallet (or reload) as well. Meant for a "delete local data" action,
 * beside the SDK's `client.resetLocalData()`, which leaves localStorage alone.
 */
export async function clearInAppPublishSession(): Promise<void> {
  if (typeof window !== 'undefined') {
    try {
      const keys: string[] = []
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (key?.startsWith(SEED_IN_APP_SESSION_PREFIX)) keys.push(key)
      }
      // Works before initPublish too: without a client id there is no default key to know of.
      const thirdwebClientId = getConfigRef()?.thirdwebClientId
      if (thirdwebClientId) keys.push(`walletToken-${thirdwebClientId}`)
      for (const key of keys) localStorage.removeItem(key)
    } catch {
      /* private mode */
    }
    try {
      sessionStorage.removeItem(USER_DISCONNECTED_SESSION_KEY)
    } catch {
      /* private mode */
    }
  }
  await clearPublishWallet()
}

/**
 * Copies Thirdweb in-app auth tokens between default localStorage keys and the
 * prefixed keys used by publish in-app wallets (`seedProtocol:inAppPublish:`).
 *
 * Modular ConnectButton writes the fresh session to prefixed storage; bare may be
 * stale. Prefer prefixed when both exist so managed-wallet autoConnect does not
 * overwrite a valid JWT with an old bare token. After {@link disconnectPublishWallet}, and until
 * {@link markPublishWalletConnected}, it doesn't copy bare → prefixed, so a leftover bare token
 * can't sign the user back in.
 */
export function syncPublishInAppAuthToken(): {
  syncedBareToPrefixed: boolean
  syncedPrefixedToBare: boolean
} {
  if (typeof window === 'undefined') {
    return { syncedBareToPrefixed: false, syncedPrefixedToBare: false }
  }
  const { thirdwebClientId } = getPublishConfig()
  if (!thirdwebClientId) {
    return { syncedBareToPrefixed: false, syncedPrefixedToBare: false }
  }
  try {
    const bareKey = `walletToken-${thirdwebClientId}`
    const prefixedKey = `${SEED_IN_APP_SESSION_PREFIX}${bareKey}`
    const bare = localStorage.getItem(bareKey)
    const prefixed = localStorage.getItem(prefixedKey)

    let syncedBareToPrefixed = false
    let syncedPrefixedToBare = false

    // Only copy bare → prefixed when prefixed is missing (cold-start / refresh recovery).
    if (bare && !prefixed && !userChosePublishWalletDisconnect()) {
      localStorage.setItem(prefixedKey, bare)
      syncedBareToPrefixed = true
    }
    if (prefixed && !bare) {
      localStorage.setItem(bareKey, prefixed)
      syncedPrefixedToBare = true
    }
    if (prefixed && bare && bare !== prefixed) {
      localStorage.setItem(bareKey, prefixed)
      syncedPrefixedToBare = true
    }

    return { syncedBareToPrefixed, syncedPrefixedToBare }
  } catch {
    return { syncedBareToPrefixed: false, syncedPrefixedToBare: false }
  }
}

/**
 * Restores the session of an in-app wallet and returns its account, or null when it has none:
 * `'managed'` is {@link getManagedAccountWallet}, `'admin'` is {@link getModularAccountWallet}.
 * Syncs the auth token first, since the wallets read only the prefixed key.
 *
 * @throws thirdweb's error when there is no session, and the wallet getters' errors for a local
 * chain they can't work on. Callers wrap them in their own error type.
 */
export async function connectInApp(
  role: 'managed' | 'admin',
  chain: Chain = getPublishThirdwebChain(),
): Promise<Account | null> {
  syncPublishInAppAuthToken()
  const wallet = role === 'managed' ? getManagedAccountWallet() : getModularAccountWallet()
  await wallet.autoConnect({ client: getClient(), chain })
  return wallet.getAccount() ?? null
}

export { getClient } from './publishThirdwebClient'

export const wallets = [
  // embeddedWallet(),
  createWallet('io.metamask',),
  // createWallet("com.coinbase.wallet"),
  // createWallet("me.rainbow"),
]

/**
 * @deprecated Always returns null: its implementation was never finished. Use thirdweb's
 * `useActiveAccount()`, or `useSeedWallet()` from @seedprotocol/publish. Will be removed.
 */
export const useLocalWalletAccount = (): Account | null => null

export const useActiveSmartWalletContract = () => {
  const account = useActiveAccount()

  const [ contract, setContract, ] = useState<ThirdwebContract | null>(null,)

  useEffect(() => {
    if ( !account || !account.address ) {
      return
    }

    setContract(getContract({
      client: getClient(),
      chain   : getPublishThirdwebChain(),
      address : account.address,
    },),)

  }, [ account, ],)

  return contract
}

/**
 * Returns the deterministic smart wallet address for an admin signer and optional data.
 */
export async function getSmartWalletAddressForAdmin (
  adminAddress: string,
  data: string = '0x',
): Promise<string> {
  return readFactoryGetAddress(adminAddress as Address, data as Hex)
}

/**
 * Returns true if the given address has contract bytecode deployed (e.g. a ManagedAccount).
 */
export async function isSmartWalletDeployed ( smartWalletAddress: string, ): Promise<boolean> {
  return isContractDeployed(smartWalletAddress)
}

/** Polls chain bytecode until the smart account is deployed or attempts are exhausted. */
export async function pollSmartWalletDeployed(
  smartWalletAddress: string,
  attempts?: number,
  intervalMs?: number,
): Promise<boolean> {
  return pollDeployed(smartWalletAddress, attempts, intervalMs)
}

/**
 * Resolves the smart wallet address and account to use for publish.
 * If the user has no connected account or no deployed ManagedAccount, returns needsDeploy.
 *
 * When using EIP4337 (in-app wallet with account abstraction), account.address is already
 * the smart wallet address. We detect that case and use it directly instead of deriving
 * via getSmartWalletAddressForAdmin (which assumes account.address is the EOA admin).
 */
export async function resolveSmartWalletForPublish (
  account: Account | null,
): Promise<{ address: string; account: Account } | { needsDeploy: true }> {
  if ( !account ) {
    return { needsDeploy: true }
  }
  // If account.address is already a deployed smart wallet (e.g. from EIP4337), use it directly
  const accountIsDeployedSmartWallet = await isSmartWalletDeployed(account.address,)
  if ( accountIsDeployedSmartWallet ) {
    return { address: account.address, account }
  }
  // Otherwise derive smart wallet from EOA admin (e.g. MetaMask)
  const smartWalletAddress = await getSmartWalletAddressForAdmin(account.address,)
  const deployed = await isSmartWalletDeployed(smartWalletAddress,)
  if ( deployed ) {
    return { address: smartWalletAddress, account }
  }
  return { needsDeploy: true }
}

/** External wallets (MetaMask, Rainbow) for the deploy flow only; no account abstraction. */
export const ExternalWalletsForDeploy = [
  createWallet('io.metamask',),
  createWallet('me.rainbow',),
]

export const deploySmartWalletContract = async ( localAccount: Account, ) => {
  const accountContract = getContract({
    client: getClient(),
    chain   : getPublishThirdwebChain(),
    address : localAccount.address,
  },)
  const result = await deploySmartAccount({
    smartAccount    : localAccount,
    chain           : getPublishThirdwebChain(),
    client          : getClient(),
    accountContract,
  },)
  logger('deploySmartAccount result:', result,)
  return result
}

/**
 * Deploys a ManagedAccount by calling the Thirdweb factory `createAccount`.
 * Prefer the modular EIP-7702 in-app wallet as `signingAccount` (sponsorGas); it is more reliable
 * than `deploySmartAccount` on the counterfactual EIP-4337 managed wallet (UserOp factory deploy).
 */
export async function deployManagedAccountViaFactory(params: {
  adminAddress: string
  signingAccount: Account | PublishWallet
  data?: `0x${string}`
}): Promise<void> {
  const { asThirdwebPublishWallet } = await import('./adapters/thirdwebAccount')
  const wallet = asThirdwebPublishWallet(params.signingAccount as Account | PublishWallet)
  const tx = encodeCreateAccount(
    params.adminAddress as Address,
    (params.data ?? '0x') as Hex,
  )
  await wallet.txSender.sendTransaction(tx)
}

export const appMetadata = {
  name: "Seed Protocol",
  description: "Seed Protocol",
  url: "https://seedprotocol.io",
}

/**
 * Connects the managed account wallet (EIP4337 in-app wallet) and returns its address.
 * Use this when you need the connected managed account address for publish flows.
 *
 * @param chain - The chain to connect to (defaults to the publish chain)
 * @returns The connected managed account's address
 * @throws Error if the managed account cannot be connected or retrieved
 */
export async function getConnectedManagedAccountAddress(
  chain: Chain = getPublishThirdwebChain()
): Promise<string> {
  const managedAccount = await connectInApp('managed', chain)
  if (!managedAccount) {
    throw new Error('Failed to get managed account')
  }
  return managedAccount.address
}

/**
 * The user's in-app EOA ({@link getModularAccountWallet}), connected on the publish chain, or null
 * when it can't be connected.
 *
 * @throws for EIP-7702 on a local chain, as {@link getModularAccountWallet} does: signing in again
 * wouldn't help.
 */
export async function getConnectedAccount(): Promise<Account | null> {
  getModularAccountWallet() // outside the try, for its error
  try {
    return await connectInApp('admin')
  } catch {
    return null
  }
}

/**
 * Same as {@link getConnectedAccount}: the in-app modular wallet (EIP-7702) on the publish chain.
 * Prefer this name at modular publish entry points for clarity.
 */
export async function getConnectedModularAccount(): Promise<Account | null> {
  return getConnectedAccount()
}

function managedAccountFactoryFor(config: PublishConfig): string {
  const chainId = getPublishThirdwebChain(config).id
  const factory = config.managedAccountFactoryAddress ?? MANAGED_ACCOUNT_FACTORY_ADDRESSES[chainId]
  if (!factory) {
    throw new Error(
      `@seedprotocol/publish: no ManagedAccount factory is known for chain ${chainId}. Pass managedAccountFactoryAddress in publish config, or use the EOA / direct EAS path.`,
    )
  }
  return factory
}

/**
 * One instance per settings so Thirdweb session, Connect UI and `autoConnect` share a wallet
 * object. Rebuilt when the chain, RPC, factory or `PublishConfig.thirdweb` change
 * (e.g. `PublishProvider` applies config after first render).
 */
let _managedInAppWallet: { key: string; wallet: Wallet } | null = null

/**
 * Managed (EIP-4337) in-app wallet: the user's ManagedAccount smart account, admin = the
 * user's in-app EOA. Publishes are UserOps from this account.
 */
export const getManagedAccountWallet = (config?: PublishConfig) => {
  const cfg = config ?? getConfigRef()
  const chain = getPublishThirdwebChain(cfg ?? undefined)
  const factoryAddress = cfg ? managedAccountFactoryFor(cfg) : requireManagedAccountFactoryAddress()
  const { bundlerUrl, sponsorGas, authOptions } = resolveThirdwebWalletOptions(cfg)
  if (!bundlerUrl && isLocalThirdwebChain(chain)) {
    throw new Error(
      `@seedprotocol/publish: chain ${chain.id} is local, so Thirdweb's hosted bundler cannot reach it. Set PublishConfig.thirdweb.bundlerUrl to the chain's bundler (seedTwinConfig does this for the twin).`,
    )
  }
  const key = [chain.id, chain.rpc, factoryAddress, bundlerUrl ?? '', sponsorGas, authOptions.join(',')]
    .join('|')
    .toLowerCase()
  if (_managedInAppWallet?.key !== key) {
    logGas('managed wallet built', {
      chainId: chain.id,
      sponsorGas,
      bundlerUrl: bundlerUrl ?? '(thirdweb default)',
      paymasterHook: sponsorGas ? 'installed' : 'none (thirdweb estimates callGasLimit itself)',
    })
    _managedInAppWallet = {
      key,
      wallet: inAppWallet({
        storage: getSharedPublishInAppWalletStorage(),
        auth: { options: authOptions },
        executionMode: {
          mode: 'EIP4337',
          smartAccount: {
            chain,
            factoryAddress,
            sponsorGas,
            overrides: {
              ...(bundlerUrl ? { bundlerUrl } : {}),
              // Adds headroom to callGasLimit; see seedPaymaster.
              ...(sponsorGas ? { paymaster: seedPaymaster(getClient, chain, bundlerUrl) } : {}),
              // A send's pinned key, else a random key as Thirdweb's own default, whose sequence is 0.
              getAccountNonce: seedAccountNonce,
            },
          },
        },
      }),
    }
  }
  return _managedInAppWallet.wallet
}

let _modularInAppWallet: { key: string; wallet: Wallet } | null = null

/**
 * The user's in-app EOA (same login and storage as {@link getManagedAccountWallet}), which is
 * the ManagedAccount's admin. Sends admin-only transactions such as `installSeedExecutor`.
 * `PublishConfig.thirdweb.modularWalletMode` picks EIP-7702 (default; gas-sponsored unless
 * `thirdweb.sponsorGas` is false) or a plain EOA.
 *
 * @throws for EIP-7702 on a local chain: Thirdweb runs 7702 through its hosted bundler, which
 * cannot reach it, sponsored or not.
 */
export const getModularAccountWallet = (config?: PublishConfig) => {
  const cfg = config ?? getConfigRef()
  const { modularWalletMode, sponsorGas, authOptions } = resolveThirdwebWalletOptions(cfg)
  if (modularWalletMode === 'EIP7702') {
    const chain = getPublishThirdwebChain(cfg ?? undefined)
    if (isLocalThirdwebChain(chain)) {
      throw new Error(
        `@seedprotocol/publish: chain ${chain.id} is local, and Thirdweb's EIP-7702 mode needs its hosted bundler, which cannot reach it. Set PublishConfig.thirdweb.modularWalletMode to 'EOA' and fund the in-app EOA (seedTwinConfig does this for the twin).`,
      )
    }
  }
  const key = `${modularWalletMode}|${sponsorGas}|${authOptions.join(',')}`
  if (_modularInAppWallet?.key !== key) {
    _modularInAppWallet = {
      key,
      wallet: inAppWallet({
        storage: getSharedPublishInAppWalletStorage(),
        auth: { options: authOptions },
        executionMode:
          modularWalletMode === 'EOA' ? { mode: 'EOA' } : { mode: 'EIP7702', sponsorGas },
      }),
    }
  }
  return _modularInAppWallet.wallet
}

/** Wallets for `ConnectButton`; pass the context config so the first render uses it. */
export const getWalletsForConnectButton = (config?: PublishConfig) => {
  const cfg = config ?? getConfigRef() ?? undefined
  return cfg?.useModularExecutor ? [getModularAccountWallet(cfg)] : [getManagedAccountWallet(cfg)]
}
