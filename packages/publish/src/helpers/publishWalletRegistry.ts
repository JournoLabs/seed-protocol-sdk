import { client as seedClient } from '@seedprotocol/sdk'
import type { PublishWallet } from './seedSigner'

export type PublishWalletSession = PublishWallet & {
  /** Addresses to treat as owned in the Seed SDK (EOA + smart account, etc.). */
  ownedAddresses?: string[]
  /** Preferred publisher address for new seeds (defaults to signer.address). */
  publisherAddress?: string
  /**
   * Admin (EOA) of the smart account this session publishes from, when there is one. Lets publish
   * tell an undeployed smart account from an EOA, which both have no bytecode.
   */
  adminAddress?: string
  /**
   * Signs Arweave data items (bundler and Turbo uploads). They need a plain ECDSA key: a smart
   * account's signatures (EIP-1271/6492) don't verify as data items, so a smart wallet sets its
   * admin EOA here. Without it, publish uses `signer` only when the wallet is an EOA.
   */
  dataItemSigner?: import('./seedSigner').SeedSigner
  /**
   * Deploys the publisher's smart account (kind 'smart') when it has no code yet. Publish calls it
   * before a first publish instead of refusing it; ConnectButton sets it for its smart wallet.
   */
  deploy?: () => Promise<void>
}

/**
 * The data-item signer to default to for this wallet: its own `dataItemSigner`, else its signer
 * when that is an EOA's (`kind` other than `'smart'`). Undefined for a smart account with no EOA
 * signer, whose signatures data items can't use.
 */
export function defaultDataItemSigner(
  wallet: (Partial<PublishWalletSession> & Pick<PublishWallet, 'signer'>) | null | undefined,
): import('./seedSigner').SeedSigner | undefined {
  if (!wallet) return undefined
  if (wallet.dataItemSigner) return wallet.dataItemSigner
  return wallet.kind === 'smart' ? undefined : wallet.signer
}

/**
 * The data-item signer for a publish from `wallet` as `publisherAddress` when the caller passed
 * none: the registered session's `dataItemSigner` when the session publishes as that address,
 * else {@link defaultDataItemSigner} of the wallet.
 */
export function dataItemSignerForPublish(
  wallet: (Partial<PublishWalletSession> & Pick<PublishWallet, 'signer'>) | null | undefined,
  publisherAddress: string,
): import('./seedSigner').SeedSigner | undefined {
  const sessionPublisher = session?.publisherAddress ?? session?.txSender.address
  if (session?.dataItemSigner && sessionPublisher?.toLowerCase() === publisherAddress.trim().toLowerCase()) {
    return session.dataItemSigner
  }
  return defaultDataItemSigner(wallet)
}

let session: PublishWalletSession | null = null

/**
 * Every address a publish resumed with `wallet` may run as: its `publisherAddress`, its sender's and
 * signer's, and its `ownedAddresses` (a smart account and its admin). Lowercase.
 */
export function publishAddressesOf(wallet: PublishWalletSession | null | undefined): Set<string> {
  const addresses = new Set<string>()
  if (!wallet) return addresses
  for (const a of [wallet.publisherAddress, wallet.txSender.address, wallet.signer.address, ...(wallet.ownedAddresses ?? [])]) {
    if (a?.trim()) addresses.add(a.trim().toLowerCase())
  }
  return addresses
}

/**
 * Whether a publish that runs as `address` may attest with `wallet`: `address` is one of
 * {@link publishAddressesOf}, in any letter case. A publish with no address passes, since no wallet
 * can attest as it anyway.
 */
export function publishesAs(wallet: PublishWalletSession | null | undefined, address: unknown): boolean {
  if (typeof address !== 'string' || !address.trim()) return true
  return publishAddressesOf(wallet).has(address.trim().toLowerCase())
}

const publishAddressListeners = new Set<() => void>()
let lastPublishAddresses = ''

/**
 * Calls `listener` when the addresses the registered wallet may publish as ({@link publishAddressesOf})
 * change, including to none. Registering a wallet with the same addresses again doesn't call it.
 * Internal: the publish manager re-checks publishes waiting for a wallet on it. Returns the
 * unsubscribe function.
 */
export function onPublishAddressChange(listener: () => void): () => void {
  publishAddressListeners.add(listener)
  return () => {
    publishAddressListeners.delete(listener)
  }
}

function setSession(next: PublishWalletSession | null): void {
  session = next
  const key = [...publishAddressesOf(next)].sort().join(',')
  if (key === lastPublishAddresses) return
  lastPublishAddresses = key
  for (const listener of [...publishAddressListeners]) {
    try {
      listener()
    } catch (err) {
      console.warn('[publishWalletRegistry] Publish address listener threw:', err)
    }
  }
}

/** Resolves once `client.init` has finished, which `client.setAddresses` requires. */
export function waitUntilSeedInitialized(): Promise<void> {
  if (seedClient.isInitialized()) return Promise.resolve()
  return new Promise((resolve) => {
    seedClient.onReady(() => resolve())
  })
}

/**
 * Register the active publish wallet (EIP-1193, ethers, Thirdweb adapter, etc.).
 * Syncs owned addresses into the Seed SDK when possible. A disconnect or another wallet while that
 * runs wins: the rest is skipped.
 */
export async function setPublishWallet(
  next: PublishWalletSession | null,
): Promise<void> {
  setSession(next)
  if (!next) return
  await waitUntilSeedInitialized()
  if (session !== next) return
  const owned = new Set<string>()
  for (const a of next.ownedAddresses ?? []) {
    if (a) owned.add(a.toLowerCase())
  }
  owned.add(next.signer.address.toLowerCase())
  owned.add(next.txSender.address.toLowerCase())
  if (next.publisherAddress) owned.add(next.publisherAddress.toLowerCase())
  try {
    // Watched addresses aren't the wallet's: keep them (setAddresses replaces both lists).
    const { watched } = await seedClient.getAddresses()
    if (session !== next) return
    await seedClient.setAddresses({ owned: [...owned], watched })
    if (session !== next) return
    const claimAs = next.publisherAddress ?? next.signer.address
    if (claimAs) {
      await seedClient.claimUnpublishedDrafts(claimAs)
    }
  } catch (err) {
    console.warn('[publishWalletRegistry] Failed to set seed client addresses:', err)
  }
}

export function getPublishWallet(): PublishWalletSession | null {
  return session
}

/**
 * Forget the publish wallet and stop treating its addresses as owned in the Seed SDK (watched
 * addresses are kept). New drafts are then signed-out drafts, editable until a wallet connects
 * and claims them; drafts stamped with the old wallet are read-only until it reconnects.
 */
export async function clearPublishWallet(): Promise<void> {
  setSession(null)
  if (!seedClient.isInitialized()) return
  try {
    const { watched } = await seedClient.getAddresses()
    // A wallet connected while we read: its addresses win.
    if (session) return
    await seedClient.setAddresses({ owned: [], watched })
  } catch (err) {
    console.warn('[publishWalletRegistry] Failed to clear seed client owned addresses:', err)
  }
}
