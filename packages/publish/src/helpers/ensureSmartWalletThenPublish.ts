import type { Item } from '@seedprotocol/sdk'
import type { Account } from 'thirdweb/wallets'
import {
  getConnectedAccount,
  getConnectedManagedAccountAddress,
  resolveSmartWalletForPublish,
} from './thirdweb'
import { fromThirdwebAccount } from './adapters/thirdwebAccount'
import { coerceDataItemSigner } from './coerceDataItemSigner'
import { startPublish } from './ensureWalletThenPublish'
import { stopsSoFar } from '../services/publishManager/stopsBeforeRun'
import type { CreatePublishOptions } from '../config'
import { getPublishConfig } from '../config'
import { ManagedAccountPublishError } from '../errors'
import { getPublishThirdwebChain } from './thirdwebChain'
import { getPublishChainName } from './chainConfig'

export type EnsureSmartWalletResult =
  | Extract<import('./ensureWalletThenPublish').EnsureWalletThenPublishResult, { outcome: 'started' | 'already_publishing' | 'stopped' | 'parked_in_other_tab' | 'attempt_open' }>
  | { outcome: 'no_address' }
  | { outcome: 'needs_deploy' }
  | { outcome: 'managed_not_ready'; error: ManagedAccountPublishError }

const MSG_NO_ACCOUNT_MODULAR =
  'A connected wallet is required for publishing with the modular executor. Connect your wallet and try again.'

/** The cause, which the error's message includes, says what to change. */
const MSG_CONFIG_MODULAR = 'The publish config cannot connect the in-app wallet.'

const MSG_MANAGED_UNAVAILABLE = () =>
  `Could not connect the managed publishing account on ${getPublishChainName()}. Reconnect with the same sign-in method and try again.`

/** The caller's data item signer, which here may also be a thirdweb Account. */
function callerDataItemSigner(signer: CreatePublishOptions['dataItemSigner'] | Account): CreatePublishOptions['dataItemSigner'] {
  if (!signer) return undefined
  return coerceDataItemSigner(signer as CreatePublishOptions['dataItemSigner']) ?? fromThirdwebAccount(signer as Account).signer
}

/**
 * Thirdweb path: resolves the smart wallet for the current account; if deployed, starts publish.
 * Prefer {@link ensureWalletThenPublish} for vendor-neutral entry.
 */
export async function ensureSmartWalletThenPublish(
  item: Item<any>,
  activeAccount: Account | null | undefined,
  getAddress: () => Promise<string | null>,
  options?: CreatePublishOptions,
): Promise<EnsureSmartWalletResult> {
  const stopsBefore = stopsSoFar(item.seedLocalId)
  const config = getPublishConfig()
  const address = await getAddress()
  if (!address || !address.trim()) {
    return { outcome: 'no_address' }
  }

  if (config.useModularExecutor) {
    let modularAccount: Account | null
    try {
      modularAccount = await getConnectedAccount()
    } catch (cause) {
      return {
        outcome: 'managed_not_ready',
        error: new ManagedAccountPublishError(MSG_CONFIG_MODULAR, 'MANAGED_ACCOUNT_UNAVAILABLE', undefined, cause),
      }
    }
    if (!modularAccount) {
      return {
        outcome: 'managed_not_ready',
        error: new ManagedAccountPublishError(MSG_NO_ACCOUNT_MODULAR, 'MANAGED_ACCOUNT_UNAVAILABLE'),
      }
    }

    let managedAddress: string
    try {
      managedAddress = await getConnectedManagedAccountAddress(getPublishThirdwebChain())
    } catch (cause) {
      return {
        outcome: 'managed_not_ready',
        error: new ManagedAccountPublishError(
          MSG_MANAGED_UNAVAILABLE(),
          'MANAGED_ACCOUNT_UNAVAILABLE',
          undefined,
          cause,
        ),
      }
    }

    // The in-app EOA publishes as the ManagedAccount. createPublish signs data items with the
    // caller's signer, else the config's, else the registered session's, else this EOA.
    const wallet = fromThirdwebAccount(modularAccount, { kind: 'modular' })
    return startPublish(item, managedAddress, wallet, {
      ...options,
      dataItemSigner: callerDataItemSigner(options?.dataItemSigner),
    }, stopsBefore)
  }

  const resolved = await resolveSmartWalletForPublish(activeAccount ?? null)
  if ('address' in resolved) {
    const wallet = fromThirdwebAccount(resolved.account, { kind: 'smart' })
    // The smart account can't sign data items. When the account is its admin EOA (the smart wallet
    // was derived from it), the wallet brings that EOA as its signer. createPublish uses it after
    // the caller's, the config's and the registered session's.
    const accountIsAdmin = resolved.address.toLowerCase() !== resolved.account.address.toLowerCase()
    const publishWallet = accountIsAdmin
      ? { ...wallet, dataItemSigner: fromThirdwebAccount(resolved.account, { kind: 'eoa' }).signer }
      : wallet
    return startPublish(item, resolved.address, publishWallet, {
      ...options,
      dataItemSigner: callerDataItemSigner(options?.dataItemSigner),
    }, stopsBefore)
  }
  return { outcome: 'needs_deploy' }
}
