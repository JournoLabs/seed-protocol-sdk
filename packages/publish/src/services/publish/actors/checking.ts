import type { PublishMachineContext } from '../../../types'

type FromCallbackInput<T> = { context: T; event?: unknown }
import { EventObject, fromCallback } from 'xstate'
import { getAccountCodeKind, readUntil } from '~/helpers/chainClient'
import { getPublishWallet } from '~/helpers/publishWalletRegistry'
import { itemNeedsArweaveUpload } from '../helpers/itemNeedsArweave'
import { ensureEasSchemasForItem } from '../helpers/ensureEasSchemas'
import {
  assertLocalDbChain,
  isItemOwned,
  RelatedItemUnpublishedError,
  summarizePublishUploads,
  validateItemForPublish,
} from '@seedprotocol/sdk'
import { getPublishConfig } from '~/config'
import { getPublishChainName } from '../../../helpers/chainConfig'
import { verifyPublishChain } from '../../../helpers/verifyPublishChain'
import { AttestationOutcomeUnknownError, LicenseOfferSchemaNotRegisteredError, ManagedAccountPublishError, PublishWalletMissingError, UploadNeedsConfirmError, UploadTooLargeError } from '../../../errors'
import { estimateUpload } from '../../publishCost/uploadEstimate'
import { PLACEHOLDER_ARWEAVE_TX_ID } from '~/helpers/publishSize'
import { expectedPartCount } from '~/helpers/publishParts'
import { partsSentUnderNonceKey, recordedPublishParts } from '~/helpers/nonceKeyParts'
import { normalizePublishRequest } from './publishRequestNormalize'
import { LICENSE_OFFER_SCHEMA_UID, licenseOfferAttestation, parseLicenseOffer } from '../../licenseOffer'
import { getSchemaRecord } from '~/helpers/schemaRegistry'
import { authorizationGas } from '../../publishCost/estimatePublishCost'
import { heuristicPublishGas } from '../../publishCost/gasHeuristics'
import { confirmSelfPayIfSponsorLow } from '../../sponsorStatus/sponsorStatus'
import { assertSeedDelegateEas, sendsThroughSeedDelegate } from '~/helpers/seedDelegate'
import { sendsAsManagedAccount } from '~/helpers/seedSigner'

const activePublishProcesses = new Set<string>()

/**
 * How `publisherAddress` attests. `sender` is the wallet's sender, which decides whether an EOA
 * that isn't on the Seed delegate yet delegates to it on this send (ADR 0040).
 */
export async function resolveAttestationStrategy(
  publisherAddress: string,
  sender?: Pick<import('~/helpers/seedSigner').SeedTxSender, 'delegatesTo'>,
): Promise<'multiPublish' | 'directEas'> {
  const cfg = getPublishConfig()
  if (cfg.useDirectEas) return 'directEas'
  if (cfg.useModularExecutor) return 'multiPublish'
  // An EOA on the Seed delegate, or delegating to it with this send, sends multiPublish to itself.
  if (await sendsThroughSeedDelegate(publisherAddress, sender)) return 'multiPublish'
  // Any other EIP-7702 delegated EOA has code, but no multiPublish: it attests directly, like an
  // EOA with no code.
  const kind = await getAccountCodeKind(publisherAddress)
  return kind === 'contract' ? 'multiPublish' : 'directEas'
}

/**
 * Direct EAS is for EOAs (and `useDirectEas`). A publisher with no bytecode is attested straight
 * to EAS only when the wallet says it is an EOA and signs as the publisher; an undeployed smart
 * account, an unknown wallet, or a wallet that sends as someone else is refused.
 */
export function directEasRefusal(
  problem: import('../helpers/undeployedSmartAccount').DirectEasProblem | null,
  publisherAddress: string,
  wallet: Partial<import('~/helpers/seedSigner').PublishWallet> | undefined,
): Error | null {
  const chain = getPublishChainName()
  switch (problem) {
    case null:
      return null
    case 'smart_account':
      return new ManagedAccountPublishError(
        `The publishing smart account ${publisherAddress} is not deployed on ${chain} yet. Deploy it first (your wallet's setup flow, or deploySmartWalletContract from @seedprotocol/publish/thirdweb), then publish again.`,
        'MANAGED_ACCOUNT_NOT_DEPLOYED',
        publisherAddress,
      )
    case 'sender_is_not_publisher':
      return new Error(
        `The publish wallet sends as ${wallet?.txSender?.address}, not as the publisher ${publisherAddress}, which has no contract deployed on ${chain}. Attesting directly to EAS would record the wrong attester. Connect the publisher's wallet, or deploy the publisher's smart account first.`,
      )
    case 'signer_is_not_publisher':
      return new Error(
        `The publish wallet signs as ${wallet?.signer?.address}, not as the publisher ${publisherAddress}. Attesting directly to EAS would record the wrong attester.`,
      )
    case 'unknown_wallet_kind':
      return new Error(
        `The publisher ${publisherAddress} has no contract on ${chain}, and the publish wallet doesn't say whether it is an EOA or an undeployed smart account. Build it with fromEip1193Provider or fromEthersWallet, set kind: 'eoa' on the PublishWallet, or set useDirectEas to attest directly anyway.`,
      )
  }
}

/** A ManagedAccount the publish wallet sends as, with no code on the publish chain. */
function managedAccountNotDeployed(managedAddress: string): ManagedAccountPublishError {
  return new ManagedAccountPublishError(
    `The ManagedAccount ${managedAddress} that the publish wallet sends as is not deployed on ${getPublishChainName()} yet. Its first transaction through createManagedAccountTxSender deploys it; send one, then publish again.`,
    'MANAGED_ACCOUNT_NOT_DEPLOYED',
    managedAddress,
  )
}

/** The registered session's deploy, when it publishes as this address. */
function deployerFor(publisherAddress: string): (() => Promise<void>) | undefined {
  const session = getPublishWallet()
  const sessionPublisher = session?.publisherAddress ?? session?.txSender.address
  if (!session?.deploy || !sessionPublisher) return undefined
  return sessionPublisher.toLowerCase() === publisherAddress.toLowerCase() ? session.deploy : undefined
}

export const checking = fromCallback<EventObject, FromCallbackInput<PublishMachineContext>>(
  ({ sendBack, input: { context } }) => {
    const { item, account, wallet, publishMode, address, uploadLimits, confirmUpload } = context

    const _check = async () => {
      const owned = await isItemOwned(item)
      if (!owned) {
        sendBack({ type: 'notOwner' })
        return
      }

      if (activePublishProcesses.has(item.seedLocalId)) {
        sendBack({
          type: 'redundantPublishProcess',
        })
        return
      }

      activePublishProcesses.add(item.seedLocalId)

      try {
        // The local DB must hold data from the chain we are about to attest on.
        await assertLocalDbChain()
        // RPC chain id and contract deployments; cached after the first success.
        await verifyPublishChain()

        // References to unpublished (revoked) items and the upload size limits fail the publish
        // before schemas are registered or any file is read; validateItemForPublish below
        // reports the references too.
        const uploads = await summarizePublishUploads(item, { publishMode: publishMode ?? 'patch' })
        const { unpublishedRelatedItems } = uploads
        if (unpublishedRelatedItems.length > 0) {
          activePublishProcesses.delete(item.seedLocalId)
          sendBack({
            type: 'validationFailed',
            errors: new RelatedItemUnpublishedError(unpublishedRelatedItems).validationErrors,
          })
          return
        }

        const upload = estimateUpload(uploads, uploadLimits)
        const uploadRefusal = upload.tooLarge
          ? new UploadTooLargeError(upload)
          : upload.requiresConfirm && !confirmUpload
            ? new UploadNeedsConfirmError(upload)
            : null
        if (uploadRefusal) {
          activePublishProcesses.delete(item.seedLocalId)
          sendBack({ type: 'checkingFailed', error: uploadRefusal })
          return
        }

        if (!address || typeof address !== 'string' || !address.trim()) {
          activePublishProcesses.delete(item.seedLocalId)
          sendBack({
            type: 'validationFailed',
            errors: [{ message: 'No publisher address for publish. Connect a wallet and try again.' }],
          })
          return
        }

        // ADR 0021: retracted properties are revoked after attesting, from the attester. Fail now,
        // before anything is attested and before EAS schemas are registered (which costs
        // transactions), when this wallet can't revoke.
        if (item.seedUid) {
          const { getPendingRetractions } = await import('@seedprotocol/sdk')
          const retractions = await getPendingRetractions({ seedLocalId: item.seedLocalId, seedUid: item.seedUid })
          if (retractions.length > 0) {
            const { assertCanRevokeSeedAttestations } = await import('../../revoke/revokeAttestations')
            await assertCanRevokeSeedAttestations({ seedLocalId: item.seedLocalId, seedUid: item.seedUid })
          }
        }

        // The attestation steps take the registered wallet when the run has none, so the schema
        // check does too. With no wallet at all, nothing can attest: stop before any upload.
        const publishWallet = (wallet ?? account ?? getPublishWallet()) as
          | import('~/helpers/seedSigner').PublishWallet
          | null
          | undefined
        if (!publishWallet) {
          activePublishProcesses.delete(item.seedLocalId)
          sendBack({ type: 'checkingFailed', error: new PublishWalletMissingError() })
          return
        }
        // ADR 0039: an offer that can't be attested fails the publish before anything is uploaded
        // or any model schema is registered.
        const licenseOffer = context.licenseOffer !== undefined ? parseLicenseOffer(context.licenseOffer) : undefined
        if (licenseOffer && !(await getSchemaRecord(LICENSE_OFFER_SCHEMA_UID as `0x${string}`))) {
          activePublishProcesses.delete(item.seedLocalId)
          sendBack({ type: 'checkingFailed', error: new LicenseOfferSchemaNotRegisteredError() })
          return
        }

        // A wallet sending as a ManagedAccount skips the in-app prep that deploys it, and the
        // attestation can't set up an account with no code. Refuse before schemas are registered
        // or anything is uploaded.
        if (
          getPublishConfig().useModularExecutor &&
          publishWallet.txSender &&
          sendsAsManagedAccount(publishWallet, address.trim())
        ) {
          const codeKind = await getAccountCodeKind(address.trim())
          if (codeKind !== 'contract') {
            activePublishProcesses.delete(item.seedLocalId)
            sendBack({ type: 'checkingFailed', error: managedAccountNotDeployed(address.trim()) })
            return
          }
        }

        await ensureEasSchemasForItem(item, publishWallet, {
          managedAddress: typeof address === 'string' ? address : undefined,
        })

        let attestationStrategy: 'multiPublish' | 'directEas'
        try {
          attestationStrategy = await resolveAttestationStrategy(address.trim(), publishWallet.txSender)
        } catch (cause) {
          activePublishProcesses.delete(item.seedLocalId)
          sendBack({
            type: 'checkingFailed',
            error: new Error(
              `Could not verify whether the publisher is a deployed contract on ${getPublishChainName()}. Check your RPC connection and retry.`,
              { cause },
            ),
          })
          return
        }

        // ADR 0040: attestations sent through the Seed delegate go to the EAS fixed in its code.
        const seedDelegate = getPublishConfig().seedDelegateAddress
        if (
          attestationStrategy === 'multiPublish' &&
          seedDelegate &&
          (await sendsThroughSeedDelegate(address.trim(), publishWallet.txSender))
        ) {
          await assertSeedDelegateEas(seedDelegate)
        }

        // Validate the payload the route will build: the contract links back references, direct
        // EAS defers them. Before an undeployed smart account is deployed below, so an invalid item
        // costs no transaction. Each upload gets a placeholder id of an Arweave id's length, so the
        // payload has the storage transaction attestations it will send, at their size.
        const placeholderUploads = uploads.uploadTargets.map((target) => ({ ...target, txId: PLACEHOLDER_ARWEAVE_TX_ID }))
        let expectedPublishTransactions: number | undefined
        /** Parts of this publish already recorded, by this run or (under a host key) an earlier one. */
        let partsSent: number | undefined
        const validate = async (): Promise<boolean> => {
          const validation = await validateItemForPublish(item, placeholderUploads, {
            publishMode: publishMode ?? 'patch',
            backReferences: attestationStrategy === 'multiPublish' ? 'link' : 'defer',
          })
          if (!validation.isValid) {
            activePublishProcesses.delete(item.seedLocalId)
            sendBack({ type: 'validationFailed', errors: validation.errors })
            return false
          }
          // multiPublish sends the graph in as many parts as it needs (ADR 0036): refuse one item or
          // cycle too large for a transaction on its own before anything is uploaded, and count the
          // parts. The send cuts each part again, with the gas estimate.
          if (attestationStrategy === 'multiPublish') {
            const requests = validation.payload.map((request) => normalizePublishRequest(request))
            const root = licenseOffer ? requests.find((r) => r?.localId === item.seedLocalId) : undefined
            if (root) root.listOfAttestations.push(licenseOfferAttestation(licenseOffer!))
            expectedPublishTransactions = expectedPartCount(requests, address.trim())
            // The payload holds only what is left: recorded parts' Seeds are published. Progress
            // only: a publish doesn't fail because its parts can't be counted.
            partsSent ??= await recordedPublishParts(context).then(
              (parts) => parts.length,
              () => undefined,
            )
          }
          return true
        }
        if (!(await validate())) return

        if (attestationStrategy === 'directEas' && !getPublishConfig().useDirectEas) {
          const { directEasProblem } = await import('../helpers/undeployedSmartAccount')
          let problem = directEasProblem(address.trim(), publishWallet)
          // An undeployed smart account: deploy it (one transaction), then publish through it.
          if (problem === 'smart_account') {
            const deploy = deployerFor(address.trim())
            if (deploy) {
              await deploy()
              // Read again until the RPC has the deploy's block (load-balanced nodes lag).
              const codeKind = await readUntil(
                () => getAccountCodeKind(address.trim()),
                (kind) => kind === 'contract',
              )
              if (codeKind === 'contract') {
                attestationStrategy = 'multiPublish'
                problem = null
                if (!(await validate())) return
              }
            }
          }
          const refusal = attestationStrategy === 'directEas' ? directEasRefusal(problem, address.trim(), publishWallet) : null
          if (refusal) {
            activePublishProcesses.delete(item.seedLocalId)
            sendBack({ type: 'checkingFailed', error: refusal })
            return
          }
        }

        // Before any upload: a sponsor whose deposit can't cover the publish (payment.sponsorPaymaster)
        // asks the user to pay the gas, so a refusal costs no upload.
        await confirmSelfPayIfSponsorLow({
          address: address.trim(),
          estimateGas: async () => {
            const { summarizePublishWork } = await import('@seedprotocol/sdk')
            const work = await summarizePublishWork(item, {
              publishMode: publishMode ?? 'patch',
              backReferences: attestationStrategy === 'multiPublish' ? 'link' : 'defer',
            })
            // One part's gas (each part is its own send), plus the authorization gas of a first delegate publish.
            return heuristicPublishGas(work) + (await authorizationGas())
          },
        })

        // Before any upload: a host's nonce key that can't be used, or that an earlier try spent,
        // would fail the publish at the send after paying for the uploads.
        if (context.nonceKey !== undefined) {
          const { nonceKeySender, usableHostNonceKey } = await import('~/helpers/hostNonceKey')
          const directEas = attestationStrategy === 'directEas'
          await usableHostNonceKey({
            nonceKey: context.nonceKey,
            // A run that replaced a parked split publish goes on from its next part (ADR 0036).
            part: (await partsSentUnderNonceKey(context)) + 1,
            sender: directEas ? publishWallet.txSender : await nonceKeySender(publishWallet, address.trim()),
            directEas,
          })
        }

        const needsArweave = await itemNeedsArweaveUpload(item)
        const payload = {
          attestationStrategy,
          expectedPublishTransactions,
          ...(attestationStrategy === 'multiPublish' &&
            partsSent !== undefined && {
              partsSent,
              ...(expectedPublishTransactions !== undefined && {
                expectedParts: partsSent + expectedPublishTransactions,
              }),
            }),
        } as const
        if (needsArweave) {
          sendBack({ type: 'validPublishProcess', ...payload })
        } else {
          sendBack({ type: 'skipArweave', ...payload })
        }
      } catch (err) {
        activePublishProcesses.delete(item.seedLocalId)
        console.error('[checking] failed', err)
        if (err instanceof AttestationOutcomeUnknownError) {
          sendBack({ type: 'attestationOutcomeUnknown', error: err })
          return
        }
        sendBack({
          type: 'checkingFailed',
          error: err instanceof Error ? err : new Error(String(err)),
        })
      }
    }

    _check().catch((err) => {
      activePublishProcesses.delete(item.seedLocalId)
      console.error('[checking] unhandled rejection', err)
      sendBack({
        type: 'checkingFailed',
        error: err instanceof Error ? err : new Error(String(err)),
      })
    })

    return () => {
      activePublishProcesses.delete(item.seedLocalId)
    }
  },
)
