import type { IItem, TransactionTag } from '@seedprotocol/sdk'

/** Aligns with `@seedprotocol/sdk` `PublishMode`. */
export type PublishMode = 'patch' | 'new_version'

/** Aligns with `@seedprotocol/sdk` `HtmlEmbeddedDataUriPolicy`. */
export type HtmlEmbeddedDataUriPolicy = import('@seedprotocol/sdk').HtmlEmbeddedDataUriPolicy
import type { SeedSigner, PublishWallet } from './helpers/seedSigner'
import type { ethers } from 'ethers'

/** A `multiPublish` transaction that landed, with what is needed to record it from its receipt. */
export type UnrecordedAttestation = {
  /** The `publish_attempts` row, ended by the record. */
  attemptId: string
  transactionHash: import('viem').Hex
  /** The normalized requests, in the order they were sent. */
  requests: unknown[]
  /** The account that attested. */
  attester: string
}

/** Upload data for a single publish property (storage seed). */
export type PublishUpload = {
  itemPropertyName: string
  itemPropertyLocalId: string
  seedLocalId: string
  versionLocalId: string
  transactionToSign: unknown
  /** Hex SHA-256 of the upload's content, when known: a run replacing this one reuses it on a match. */
  contentHash?: string
}

/** Arweave transaction info used in publish/upload flow. */
export interface ArweaveTransactionInfo {
  transaction: { id: string; data?: unknown; chunks?: unknown; [key: string]: unknown }
  versionId?: string
  modelName?: string
}

/** A data item a publish uploaded. */
export type UploadedItem = {
  id: string
  /** Its size as sent; null when the blob store didn't say. */
  bytes: number | null
}

/** Context for the publish state machine. */
export interface PublishMachineContext {
  item: IItem<any>
  address: string
  /** Plain model name so it survives XState snapshot persistence (Item.modelName is a getter). */
  modelName?: string
  schemaId?: string
  /**
   * Wallet used to sign DataItems and send on-chain txs (setEas / multiPublish).
   * Prefer {@link PublishWallet}; legacy `account` alias accepted by createPublish coercion.
   */
  wallet?: PublishWallet
  /** @deprecated Prefer `wallet`. Kept for snapshot restore during transition. */
  account?: PublishWallet | SeedSigner
  /**
   * `wallet` is the registered publish wallet the run took when it started, not one its host passed
   * it: the attestation then uses the registered wallet, and only one that publishes as `address`
   * (#89).
   */
  walletFromRegistry?: boolean
  seedId?: string
  existingSeedUid?: string
  arweaveTransactions?: ArweaveTransactionInfo[]
  publishUploads?: unknown[]
  /** The size of each of {@link arweaveTransactions}, for the upload step under way. Null when unknown. */
  uploadSizes?: Array<number | null>
  /**
   * The data items this publish uploaded, in finished upload steps: this run's, those of a waiting
   * run it replaced, and those of the item's earlier saved runs under the same `nonceKey`. Each id
   * once. Absent when an earlier run's aren't known, such as a run an older version saved.
   */
  uploadedItems?: UploadedItem[]
  /**
   * The bytes of {@link uploadedItems}, set once the uploads are done, before attesting; `0` when
   * there was nothing to upload. `null` when a size, or what an earlier run uploaded, isn't known.
   * Saved as the row's `uploaded_bytes`.
   */
  uploadedBytes?: number | null
  completionPercentage?: number
  /** Set when machine transitions to failure (from onError or uploadError). */
  error?: unknown
  /** Which state failed (e.g. creatingArweaveDataItems, uploadingViaBundler). */
  errorStep?: string
  /** Raw EAS attestation payload from getPublishPayload, stored for later retrieval. */
  easPayload?: unknown
  /**
   * Ephemeral: full signed DataItem bytes for `uploadingViaBundler` only (dataItemSigner path).
   * Cleared from context after a successful batch upload; do not rely on this after that state.
   * Not included in DB snapshots.
   */
  signedDataItems?: { id: string; raw: Uint8Array }[]
  /**
   * uploadViaBundler has nothing to send: the app's `signDataItems` uploaded the data items itself,
   * or there were none. Saved with the publish (unlike signedDataItems), so a restored publish can
   * tell this from items it lost on reload.
   */
  bundlerUploadNotNeeded?: boolean
  /**
   * Per-publish: signs and uploads each DataItem (from createPublish options). Publish uploads
   * nothing itself on this path: it records the ids returned, in the order of `uploads`.
   * Each upload has `tags` (content + arweaveUploadTags); use when building DataItems.
   */
  signDataItems?: (
    uploads: import('./services/publish/helpers/getPublishUploadData').PublishUploadData[]
  ) => Promise<import('./config').ArweaveDataItemInfoResult[]>
  /** Per-publish: signer for DataItems (from createPublish options). */
  dataItemSigner?: ethers.Wallet | SeedSigner | PublishWallet
  /**
   * Resolved Arweave tags for this run: initPublish defaults then createPublish extras.
   * Appended after Content-SHA-256 / Content-Type on each upload.
   */
  arweaveUploadTags?: TransactionTag[]
  /**
   * Set when leaving `checking`: whether attestations use Seed `multiPublish` on the publisher/managed
   * contract or direct EAS (`createAttestationsDirectToEas`). Omitted on restored snapshots: guards
   * fall back to `getPublishConfig().useDirectEas`.
   */
  attestationStrategy?: 'multiPublish' | 'directEas'
  /**
   * Set when leaving `checking` on the `multiPublish` route: how many transactions the publish is
   * expected to go out in (ADR 0036). A lower bound from the local gas estimate; the RPC estimates
   * the send makes can raise it. Absent on direct EAS.
   */
  expectedPublishTransactions?: number
  /**
   * How many parts of this publish are recorded on chain (ADR 0036), on the `multiPublish` route:
   * the parts this run and the parked runs it replaced recorded and, with a host `nonceKey`, the item's parts any run recorded
   * under it. Set when leaving `checking`, when `createAttestations` starts (so a restored run reads
   * it from the rows again) and after each part records.
   */
  partsSent?: number
  /**
   * How many parts this publish is expected to take in all: {@link partsSent} when `checking` ran
   * plus {@link expectedPublishTransactions}, which counts what was left. Raised to one more than
   * `partsSent` while a part sent beyond the estimate hasn't held the item, and equal to `partsSent`
   * once the publish is attested.
   */
  expectedParts?: number
  /** `patch` (default): attest only pending properties on current Version. `new_version`: new Version + full snapshot. */
  publishMode?: PublishMode
  /**
   * How to handle `data:image/*` inside Html storage at publish time.
   * Per-property `htmlEmbeddedDataUriPolicy` on the schema overrides this. Default: `materialize`.
   */
  htmlEmbeddedDataUriPolicy?: HtmlEmbeddedDataUriPolicy
  /** How Arweave links are written into Html (ADR 0025). Default: `gateway`. */
  htmlArweaveRefs?: import('@seedprotocol/sdk').HtmlArweaveRefs
  /** Set during publish after embedded-image prep: Html seeds uploaded in a second pass. */
  htmlEmbeddedDeferredHtmlSeedLocalIds?: string[]
  htmlEmbeddedPhase1PublishUploads?: PublishUpload[]
  htmlEmbeddedPhase1ArweaveTransactions?: ArweaveTransactionInfo[]
  /**
   * Unique id for this publish actor run. Used to ignore async stale DB writes that would
   * INSERT a duplicate row after the same run already completed.
   */
  publishRunId?: string
  /**
   * The runs of this publish that parked and were replaced (ADR 0036), oldest first. Their recorded
   * parts count in {@link partsSent}.
   */
  replacedRunIds?: string[]
  /**
   * Optional callback when publish succeeds with a resolved attestation batch (tool PublishedBy flow).
   */
  onPublished?: import('./services/publishedBy').OnPublishedCallback
  /** Approves the publish before anything is spent (per publish, else `PublishConfig.authorizePublish`). */
  authorizePublish?: import('./authorization').AuthorizePublish
  /** What `authorizePublish` returned; its token goes to the upload API. Persisted for resume. */
  publishAuthorization?: import('./authorization').PublishAuthorization
  /** Upload size limits for the checking step: PublishConfig, then CreatePublishOptions. */
  uploadLimits?: import('./services/publishCost/uploadEstimate').UploadLimits
  /** CreatePublishOptions.confirmUpload: the user agreed to this publish's upload size. */
  confirmUpload?: boolean
  /** A `multiPublish` that landed and failed to record: a retry records it instead of sending. */
  unrecordedAttestation?: UnrecordedAttestation
  /**
   * Uploads of the parked run this run replaced (ADR 0036). An upload whose `itemPropertyLocalId`
   * and `contentHash` match one this run needs, and that the blob store still holds, is used as it
   * is rather than uploaded again.
   */
  reusableUploads?: Array<PublishUpload & { txId: string }>
  /** CreatePublishOptions.nonceKey: the host's id that the attestation nonce key comes from. */
  nonceKey?: string
  /** An attempt reconcile found not landed: the next send repeats it under its nonce key. */
  resumeAttemptId?: string
  /** The waiting state a `giveUp` left, to go back to while an attempt is open. */
  giveUpFrom?: 'attestationFailureRecoverable' | 'attestationFailureRecoverableDirectToEas' | 'attestationOutcomeUnknown'
  /** CreatePublishOptions.licenseOffer: an offer attested with the root's Version (ADR 0039). */
  licenseOffer?: import('./services/licenseOffer').LicenseOfferInput
  /** Resolved batch from attest actors; set on transition to success. */
  publishedBatch?: import('./services/publishedBy').PublishedBatchResult | null
  [key: string]: unknown
}