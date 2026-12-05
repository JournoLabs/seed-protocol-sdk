import { prepareTransaction, sendTransaction, type ThirdwebClient } from 'thirdweb'
import type { Account } from 'thirdweb/wallets'
import type { Address, Hex } from 'viem'
import { entryPoint06Address } from 'viem/account-abstraction'
import {
  brandSigner,
  brandTxSender,
  isPublishWallet,
  isSeedSigner,
  type PublishWallet,
  type PublishWalletKind,
  type SeedSigner,
} from '../seedSigner'
import { getPublishThirdwebChain } from '../thirdwebChain'
import { retryNonceTooLow } from '../retryNonceTooLow'
import { logGas } from '../gasLog'
import { withNonceSlot } from '../thirdwebNonceSlot'
import { getConfigRef, resolveThirdwebWalletOptions } from '../../config'
import { unreachableAfterProbe } from '../serviceUnreachable'

export type FromThirdwebAccountOptions = {
  /**
   * Thirdweb client for `prepareTransaction`. A Thirdweb Account does not carry a client.
   * Pass the secret-key client from the server, or omit this to use `getClient()`.
   */
  client?: ThirdwebClient
  /** What the account is, when the caller knows (see PublishWalletKind). */
  kind?: PublishWalletKind
  /**
   * The account's wallet honours `SeedTxRequest.nonceKey`: it comes from `getManagedAccountWallet`,
   * or is a smart wallet built with `overrides.getAccountNonce: seedAccountNonce`. Any other
   * account gets its nonce from Thirdweb. A send whose wallet never asks `seedAccountNonce` warns
   * and calls `SeedTxRequest.onNonceKeyIgnored`, so publish records the attempt as unpinned, and
   * fails the publish with `NONCE_KEY_UNUSED` when the host gave `CreatePublishOptions.nonceKey`.
   */
  pinsNonce?: boolean
}

/**
 * Wrap a Thirdweb Account so AA gas sponsorship still flows through thirdweb `sendTransaction`.
 */
export function fromThirdwebAccount(
  account: Account,
  options?: FromThirdwebAccountOptions,
): PublishWallet {
  const explicitClient = options?.client
  const address = account.address as Address
  const signer = brandSigner({
    address,
    signMessage: async ({ message }) => {
      const sig = await account.signMessage({ message })
      return sig as Hex
    },
    signTypedData: async (args) => {
      const sig = await account.signTypedData(args as Parameters<Account['signTypedData']>[0])
      return sig as Hex
    },
  })
  const txSender = brandTxSender({
    address,
    ...(options?.pinsNonce && { pinsNonceOn: entryPoint06Address }),
    sendTransaction: async (tx) => {
      const client = explicitClient ?? (await import('../publishThirdwebClient')).getClient()
      const chain = getPublishThirdwebChain()
      const transaction = prepareTransaction({
        client,
        chain,
        to: tx.to,
        data: tx.data,
        value: tx.value,
        gas: tx.gas,
      })
      logGas('sending transaction through thirdweb', {
        account: address,
        chainId: chain.id,
        to: tx.to,
        dataBytes: tx.data ? (tx.data.length - 2) / 2 : 0,
        txGas: tx.gas ?? '(none: thirdweb estimates)',
      })
      // Smart accounts send UserOps (EntryPoint nonces); this only matters for plain EOAs.
      let result
      try {
        const nonceKey = options?.pinsNonce ? tx.nonceKey : undefined
        const send = () => sendTransaction({ account, transaction })
        // A pinned send is never retried here: the slot is spent, so a retry would get a random key.
        let keyUnused = false
        result = await withNonceSlot(
          address,
          nonceKey,
          nonceKey === undefined ? () => retryNonceTooLow(send) : send,
          () => {
            keyUnused = true
            tx.onNonceKeyIgnored?.()
          },
        )
        if (keyUnused) {
          // Sent without asking for a nonce: the wallet wasn't built with seedAccountNonce. (A send
          // that fails before the hook also leaves the key unused, so only a sent one says so.)
          console.warn(
            `[@seedprotocol/publish] fromThirdwebAccount(account, { pinsNonce: true }): ${address} sent without asking ` +
              'seedAccountNonce for its nonce, so the send is not pinned. Build the smart wallet with ' +
              '`overrides.getAccountNonce: seedAccountNonce`, or drop pinsNonce.',
          )
        }
      } catch (error) {
        logGas('thirdweb sendTransaction failed', {
          account: address,
          error: error instanceof Error ? error.message : String(error),
        })
        throw (await unreachableAfterProbe(error, { rpcUrl: chain.rpc, bundlerUrl: thirdwebBundlerUrl(chain.id) })) ?? error
      }
      logGas('thirdweb sendTransaction returned', { account: address, transactionHash: result.transactionHash })
      return { transactionHash: result.transactionHash as Hex }
    },
  })
  return { signer, txSender, ...(options?.kind && { kind: options.kind }) }
}

/** The bundler a thirdweb smart account sends through: `PublishConfig.thirdweb.bundlerUrl`, else thirdweb's for the chain. */
function thirdwebBundlerUrl(chainId: number): string {
  return resolveThirdwebWalletOptions(getConfigRef()).bundlerUrl ?? `https://${chainId}.bundler.thirdweb.com/v2`
}

/**
 * Coerce Thirdweb Account, SeedSigner, or PublishWallet to PublishWallet.
 */
export function asThirdwebPublishWallet(
  accountOrWallet: Account | SeedSigner | PublishWallet,
  options?: FromThirdwebAccountOptions,
): PublishWallet {
  if (isPublishWallet(accountOrWallet)) return accountOrWallet
  if (isSeedSigner(accountOrWallet)) {
    throw new Error(
      '@seedprotocol/publish/thirdweb: SeedSigner alone cannot send sponsored txs. Pass fromThirdwebAccount(account) or a PublishWallet.',
    )
  }
  return fromThirdwebAccount(accountOrWallet, options)
}

/** @deprecated Prefer {@link asThirdwebPublishWallet}; kept for call-site migration. */
export function asSeedSignerFromThirdweb(
  accountOrWallet: Account | SeedSigner | PublishWallet,
): SeedSigner {
  if (isPublishWallet(accountOrWallet)) return accountOrWallet.signer
  if (isSeedSigner(accountOrWallet)) return accountOrWallet
  return fromThirdwebAccount(accountOrWallet).signer
}
