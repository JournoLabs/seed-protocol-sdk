import type { Account } from 'thirdweb/wallets'
import { connectInApp, getSmartWalletAddressForAdmin, isSmartWalletDeployed } from '~/helpers/thirdweb'

/**
 * The account to revoke with. When the attester is the ManagedAccount `account` administers, that is
 * the ManagedAccount, connected as the managed in-app wallet. Otherwise, or when it can't be
 * connected, it is `account`, and EAS refuses the revoke if that isn't the attester.
 */
export async function resolveRevokeAccount(params: {
  account: Account
  attester: string | null
}): Promise<Account> {
  const { account, attester } = params
  if (!attester || account.address.toLowerCase() === attester.toLowerCase()) return account

  try {
    const managedAddress = await getSmartWalletAddressForAdmin(account.address)
    if (managedAddress.toLowerCase() === attester.toLowerCase() && (await isSmartWalletDeployed(managedAddress))) {
      return (await connectInApp('managed')) ?? account
    }
  } catch {
    // Keep the connected account.
  }
  return account
}
