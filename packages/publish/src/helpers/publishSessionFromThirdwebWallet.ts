import type { Wallet } from 'thirdweb/wallets'
import type { PublishConfig } from '../config'
import { fromThirdwebAccount } from './adapters/thirdwebAccount'
import type { PublishWalletSession } from './publishWalletRegistry'
import {
  deploySmartWalletContract,
  getConnectedManagedAccountAddress,
  getSmartWalletAddressForAdmin,
} from './thirdweb'
import { getPublishThirdwebChain } from './thirdwebChain'

/**
 * The session `ConnectButton` registers for a connected Thirdweb wallet, for a host with its own
 * connect button to pass to `setPublishWallet`. Null when the wallet has no connected account.
 *
 * - `kind: 'modular'`: with `config.useModularExecutor`, the in-app EOA publishing as its
 *   ManagedAccount, whose address is looked up. The EOA signs data items.
 * - `kind: 'smart'`: a wallet with a separate admin account. The admin signs data items, and
 *   publish can `deploy` the smart account.
 * - `kind: 'eoa'`: any other wallet, and an in-app EOA whose ManagedAccount can't be looked up.
 *
 * The lookup takes time. Before registering the result, check that the user hasn't disconnected or
 * switched wallets since.
 */
export async function publishSessionFromThirdwebWallet(
  wallet: Wallet,
  config: PublishConfig,
): Promise<PublishWalletSession | null> {
  const account = wallet.getAccount()
  if (!account) return null
  const walletAdmin = wallet.getAdminAccount?.()
  const admin =
    walletAdmin && walletAdmin.address.toLowerCase() !== account.address.toLowerCase() ? walletAdmin : undefined

  const managedAddress = config.useModularExecutor
    ? await findManagedAddress(admin?.address ?? account.address, config)
    : undefined

  const addresses = {
    ownedAddresses: [...new Set([account.address, managedAddress ?? account.address].map((a) => a.toLowerCase()))],
    publisherAddress: managedAddress ?? account.address,
    ...(admin && { adminAddress: admin.address }),
  }
  if (managedAddress) {
    const publishWallet = fromThirdwebAccount(account, { kind: 'modular' })
    return { ...publishWallet, ...addresses, dataItemSigner: publishWallet.signer }
  }
  if (admin) {
    return {
      ...fromThirdwebAccount(account, { kind: 'smart' }),
      ...addresses,
      // Data items need an ECDSA signature, which a smart account can't give.
      dataItemSigner: fromThirdwebAccount(admin, { kind: 'eoa' }).signer,
      // A new user's smart wallet has no code until its first transaction: publish deploys it.
      deploy: async () => {
        await deploySmartWalletContract(account)
      },
    }
  }
  return { ...fromThirdwebAccount(account, { kind: 'eoa' }), ...addresses }
}

/** The ManagedAccount of an in-app EOA: the connected managed wallet's address, else the factory's. */
async function findManagedAddress(adminAddress: string, config: PublishConfig): Promise<string | undefined> {
  const lookUp = () =>
    getConnectedManagedAccountAddress(getPublishThirdwebChain(config))
      .catch(() => getSmartWalletAddressForAdmin(adminAddress))
      .catch(() => undefined)
  // The managed wallet may still be connecting: look twice before going without it.
  return (await lookUp()) || (await lookUp()) || undefined
}
