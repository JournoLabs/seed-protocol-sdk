import type { Item } from '@seedprotocol/sdk'
import { PublishManager, spawnPublish } from '../services/publishManager'
import { stopsSoFar } from '../services/publishManager/stopsBeforeRun'
import type { CreatePublishOptions } from '../config'
import { getPublishConfig } from '../config'
import { getPublishWallet } from './publishWalletRegistry'
import { coerceDataItemSigner } from './coerceDataItemSigner'
import { sendsAsManagedAccount, type PublishWallet } from './seedSigner'
import { createPermissionlessTxSender } from './adapters/permissionlessTxSender'
import { permissionlessSenderOptions } from './adapters/permissionlessSenderOptions'
import { resolvePublishPayment } from '../payment'
import type { ManagedAccountPublishError } from '../errors'

/**
 * `started`: the publish was spawned; `publish` is its actor. It hasn't finished: use
 * {@link publishItem} (or `item.publish()`) to wait for that. A run of the seed in this tab parked
 * after a failed attestation is replaced by it, reusing its uploads (ADR 0036).
 * `already_publishing`: that seed is publishing in this tab or another, so nothing started.
 * `stopped`: `stopPublish` or `stopAll` was called before its run started, so nothing started.
 * `parked_in_other_tab`: another tab of the app holds the seed's publish, waiting after a failed
 * attestation (ADR 0036), so nothing started; it is retried in that tab.
 * `attempt_open`: an attestation attempt for the seed is open and may still land, so nothing
 * started; settle it with `retryAttestations`, `settleAttestationAttempt` or
 * `resolveAttestationAttempt` first.
 */
export type EnsureWalletThenPublishResult =
  | {
      outcome: 'started'
      publish: import('xstate').ActorRef<any, any>
    }
  | { outcome: 'already_publishing' }
  | { outcome: 'stopped' }
  | { outcome: 'parked_in_other_tab' }
  | { outcome: 'attempt_open' }
  | { outcome: 'no_address' }
  | { outcome: 'no_wallet' }
  | { outcome: 'needs_deploy' }
  | { outcome: 'managed_not_ready'; error: ManagedAccountPublishError }

/** Spawns the publish and reports whether it started (waits for the spawn, not the publish). */
export async function startPublish(
  item: Item<any>,
  address: string,
  wallet?: PublishWallet,
  options?: CreatePublishOptions,
  /** `stopsSoFar` when the caller was asked to publish. */
  stopsBefore = stopsSoFar(item.seedLocalId),
): Promise<
  | { outcome: 'started'; publish: import('xstate').ActorRef<any, any> }
  | { outcome: 'already_publishing' }
  | { outcome: 'stopped' }
  | { outcome: 'parked_in_other_tab' }
  | { outcome: 'attempt_open' }
> {
  const blocker = await PublishManager.publishBlocker(item.seedLocalId)
  if (blocker === 'attempt_open') return { outcome: 'attempt_open' }
  if (blocker === 'parked_in_other_tab') return { outcome: 'parked_in_other_tab' }
  const { publish, stopped } = await spawnPublish(item, address, wallet, options, stopsBefore)
  if (!publish) return { outcome: stopped ? 'stopped' : 'already_publishing' }
  return { outcome: 'started', publish }
}

/**
 * Vendor-neutral publish entry: uses the registered publish wallet (EIP-1193 / permissionless / ethers).
 * With `useModularExecutor`, a registered wallet that sends as its `publisherAddress` (see
 * `sendsAsManagedAccount`) publishes as it is; otherwise this hands over to the Thirdweb
 * `ensureSmartWalletThenPublish`.
 */
export async function ensureWalletThenPublish(
  item: Item<any>,
  options?: CreatePublishOptions,
): Promise<EnsureWalletThenPublishResult> {
  const stopsBefore = stopsSoFar(item.seedLocalId)
  const config = getPublishConfig()
  const payment = resolvePublishPayment(config)
  const registered = getPublishWallet()
  if (
    payment.sender === 'modular' &&
    !(registered && sendsAsManagedAccount(registered, registered.publisherAddress))
  ) {
    // The Thirdweb in-app wallets find the ManagedAccount; a registered wallet that sends as it
    // publishes below without them.
    const { ensureSmartWalletThenPublish } = await import('./ensureSmartWalletThenPublish')
    if (stopsSoFar(item.seedLocalId) !== stopsBefore) return { outcome: 'stopped' }
    return ensureSmartWalletThenPublish(item, null, async () => {
      const w = getPublishWallet()
      return w?.publisherAddress ?? w?.signer.address ?? null
    }, options)
  }

  let session = registered
  if (!session) {
    return { outcome: 'no_wallet' }
  }

  // Upgrade EOA sender to permissionless EIP-7702 when configured.
  if (payment.sender === 'eip7702') {
    const txSender = await createPermissionlessTxSender(permissionlessSenderOptions(config, session.signer))
    session = {
      ...session,
      txSender,
      publisherAddress: session.publisherAddress ?? session.signer.address,
    }
  }

  const address =
    session.publisherAddress ?? session.txSender.address ?? session.signer.address
  if (!address?.trim()) {
    return { outcome: 'no_address' }
  }

  // Only the caller's signer: createPublish falls back to the config's, then the session's.
  return startPublish(item, address, session, {
    ...options,
    dataItemSigner: coerceDataItemSigner(options?.dataItemSigner),
  }, stopsBefore)
}
