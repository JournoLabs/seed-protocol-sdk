import type { UnrecordedAttestation } from './types'

export class AttestationVerificationError extends Error {
  constructor(
    message: string,
    public readonly seedLocalId: string,
    public readonly expectedSchemas: string[],
    public readonly foundSchemas: string[],
    public readonly code: 'METADATA_PROPERTIES_MISSING' = 'METADATA_PROPERTIES_MISSING',
  ) {
    super(message)
    this.name = 'AttestationVerificationError'
  }
}

export type ManagedAccountPublishErrorCode =
  | 'MANAGED_ACCOUNT_NOT_DEPLOYED'
  | 'MANAGED_ACCOUNT_UNAVAILABLE'
  | 'EXECUTOR_MODULE_NOT_INSTALLED'
  | 'MANAGED_ACCOUNT_SET_EAS_FAILED'
  | 'MODULAR_SIGNER_ACTIVATION_FAILED'
  | 'AUTOMATION_UNSUPPORTED_ACCOUNT'
  | 'AUTOMATION_PREFLIGHT_FAILED'
  | 'AUTOMATION_ACCOUNT_FUNDED'
  | 'PUBLISH_PREFLIGHT_FAILED'
  | 'PUBLISH_TOO_LARGE'
  | 'MULTI_PUBLISH_NOT_ROUTED'
  | 'USEROP_FAILED_NO_REASON'
  | 'USEROP_REVERTED'

/**
 * Best-effort string for RPC / thirdweb / viem failures that are not plain `Error`
 * (so logs and UIs can show the real revert or RPC reason).
 */
export function stringifyUnderlyingCause(u: unknown, maxLen = 700): string {
  if (u == null) return ''
  if (u instanceof Error) {
    const nested = u.cause instanceof Error ? ` | cause: ${u.cause.message}` : ''
    return (u.message + nested).slice(0, maxLen)
  }
  if (typeof u === 'object') {
    const o = u as Record<string, unknown>
    const parts: string[] = []
    if (typeof o.message === 'string') parts.push(o.message)
    if (typeof o.shortMessage === 'string') parts.push(o.shortMessage)
    if (typeof o.details === 'string') parts.push(o.details)
    if (typeof o.reason === 'string') parts.push(o.reason)
    if (parts.length) return parts.join(' | ').slice(0, maxLen)
    try {
      return JSON.stringify(u).slice(0, maxLen)
    } catch {
      return String(u).slice(0, maxLen)
    }
  }
  return String(u).slice(0, maxLen)
}

/**
 * Thrown or returned when the managed publishing account (on the publish chain) is missing,
 * unreachable, missing the executor module for the modular executor path, or EAS
 * pointer setup (`getEas` / `setEas`) fails, or modular session-signer activation fails.
 */
export class ManagedAccountPublishError extends Error {
  /** Original error when connection or deployment failed (avoids shadowing `Error.cause`). */
  public readonly underlyingCause?: unknown

  constructor(
    message: string,
    public readonly code: ManagedAccountPublishErrorCode,
    public readonly managedAddress?: string,
    underlyingCause?: unknown,
  ) {
    const extra =
      underlyingCause != null && underlyingCause !== ''
        ? ` (${stringifyUnderlyingCause(underlyingCause)})`
        : ''
    super(message + extra)
    this.name = 'ManagedAccountPublishError'
    this.underlyingCause = underlyingCause
  }
}

/**
 * EAS schemas a publish needs are missing and the account can't register them: an automation
 * session key may call only the executor module. Any other wallet registers them with
 * `ensureEasSchemasForModels` (or `ensureEasSchemasForItem`); which wallet doesn't matter
 * (ADR 0035). Thrown before any transaction.
 */
export class EasSchemasNotRegisteredError extends Error {
  readonly code = 'EAS_SCHEMAS_NOT_REGISTERED' as const

  constructor(
    /** The missing schema definitions, e.g. `string word_count`. */
    public readonly missing: string[],
  ) {
    const list = missing.map((def) => `"${def}"`).join(', ')
    super(
      `${missing.length === 1 ? `schema ${list} is` : `schemas ${list} are`} not registered; automation keys can't register schemas. ` +
        'Call ensureEasSchemasForModels with any wallet that isn\'t a session key first.',
    )
    this.name = 'EasSchemasNotRegisteredError'
  }
}

/** Thrown by `waitForPublishReceipt` when the transaction was mined but reverted. */
export class PublishTransactionRevertedError extends Error {
  constructor(
    public readonly transactionHash: string,
    /** The viem `TransactionReceipt`. */
    public readonly receipt: unknown,
  ) {
    super(`Transaction ${transactionHash} reverted.`)
    this.name = 'PublishTransactionRevertedError'
  }
}

/**
 * A `multiPublish` sent to an EOA on the Seed delegate (ADR 0040) whose transaction succeeded with no
 * `Attested` event from the account. The delegate inherits `Simple7702Account`'s payable fallback,
 * so a call it doesn't route lands and does nothing. Nothing was attested, so the attempt is closed
 * as reverted and a retry sends again.
 */
export class MultiPublishAttestedNothingError extends PublishTransactionRevertedError {
  readonly code = 'MULTI_PUBLISH_ATTESTED_NOTHING' as const

  constructor(
    transactionHash: string,
    receipt: unknown,
    public readonly attester: string,
  ) {
    super(transactionHash, receipt)
    this.message =
      `Transaction ${transactionHash} succeeded, but EAS recorded no attestation from ${attester}: ` +
      'the account did not run multiPublish. Nothing was attested; a retry sends again.'
    this.name = 'MultiPublishAttestedNothingError'
  }
}

/**
 * Thrown instead of sending when an earlier attempt covering these seeds is still open: its
 * transaction may have landed, so a send could attest them twice. Nothing was sent.
 */
export class AttestationAttemptOpenError extends Error {
  readonly code = 'ATTESTATION_ATTEMPT_OPEN' as const
  public readonly attemptId: string
  public readonly attemptStatus: string
  public readonly transactionHash: string | null

  constructor(
    public readonly seedLocalId: string,
    attempt: { id: string; status: string; txHash: string | null },
  ) {
    super(
      `Publish of ${seedLocalId} was not sent: an earlier attempt (${attempt.status}` +
        `${attempt.txHash ? `, transaction ${attempt.txHash}` : ''}) may have landed.`,
    )
    this.name = 'AttestationAttemptOpenError'
    this.attemptId = attempt.id
    this.attemptStatus = attempt.status
    this.transactionHash = attempt.txHash
  }
}

/**
 * Why an open attempt couldn't be settled. `pinnedNotLanded`: its pinned nonce key was never used,
 * and only the run that made it may send under that key. `noEvidence`: it has no hash and no pin, so
 * nothing on chain identifies it. `chainUnreadable`: the receipt, the key's sequence or the UserOp
 * logs couldn't be read, or the key was used and its UserOp isn't in the logs yet.
 */
export type AttestationUnknownReason = 'pinnedNotLanded' | 'noEvidence' | 'chainUnreadable'

/**
 * Why a publish is in `attestationOutcomeUnknown`: an earlier attempt may have landed and nothing
 * here can tell. Retry looks again. `PublishManager.resolveAttestationAttempt` settles it.
 */
export class AttestationOutcomeUnknownError extends Error {
  readonly code = 'ATTESTATION_OUTCOME_UNKNOWN' as const
  public readonly attemptId: string
  public readonly transactionHash: string | null

  constructor(
    public readonly seedLocalId: string,
    attempt: { id: string; txHash: string | null },
    public readonly reason: AttestationUnknownReason,
    cause?: unknown,
  ) {
    super(
      attempt.txHash
        ? `Publish of ${seedLocalId}: no receipt for transaction ${attempt.txHash}, so it may or may not have landed.`
        : `Publish of ${seedLocalId}: an attestation transaction may have gone out, and its hash was not saved.`,
      { cause },
    )
    this.name = 'AttestationOutcomeUnknownError'
    this.attemptId = attempt.id
    this.transactionHash = attempt.txHash
  }
}

export type PublishNonceKeyErrorCode =
  /** The publish wallet's sender doesn't pin its nonce, so the key would be ignored. */
  | 'NONCE_KEY_NOT_PINNED'
  /** The publish attests directly to EAS, which sends several transactions; one key can't cover them. */
  | 'NONCE_KEY_DIRECT_EAS'
  /** A UserOp already landed under the key, so a send under it can't land. */
  | 'NONCE_KEY_SPENT'
  /**
   * The wallet sent without the key (a thirdweb smart wallet built without `seedAccountNonce`), so
   * the key doesn't stop a second try from landing. The transaction went out: `transactionHash`.
   */
  | 'NONCE_KEY_UNUSED'

/**
 * `CreatePublishOptions.nonceKey` can't be used for this publish. Nothing was sent, except on
 * `NONCE_KEY_UNUSED`: the transaction in `transactionHash` went out without the key, its attempt is
 * kept with that hash, and a retry settles it from the chain rather than sending again. On
 * `NONCE_KEY_SPENT` an earlier try landed, or reverted, under the key: `findPublishByNonceKey`
 * says which. A reverted try needs a new key to publish again.
 */
export class PublishNonceKeyError extends Error {
  constructor(
    message: string,
    public readonly code: PublishNonceKeyErrorCode,
    public readonly nonceKey: string,
    /** The account the key belongs to, when known. */
    public readonly sender?: string,
    /** `NONCE_KEY_UNUSED` only: the transaction sent without the key. */
    public readonly transactionHash?: string,
  ) {
    super(message)
    this.name = 'PublishNonceKeyError'
  }
}

/**
 * Thrown when a `multiPublish` landed and recording it locally failed. Nothing was recorded. A
 * retry records it from `unrecorded` and sends nothing.
 */
export class AttestationRecordError extends Error {
  readonly code = 'ATTESTATION_RECORD_FAILED' as const

  constructor(
    public readonly unrecorded: UnrecordedAttestation,
    cause: unknown,
  ) {
    super(
      `Transaction ${unrecorded.transactionHash} attested this publish, but recording it failed: ` +
        `${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    )
    this.name = 'AttestationRecordError'
  }
}

export type PublishGasErrorCode =
  /** The paymaster declined to sponsor, and the app doesn't let users pay (`payment.whenSponsorDeclines`). */
  | 'SPONSOR_DECLINED'
  /** The paymaster couldn't be reached (network error, timeout, HTTP error). Never falls back to self-pay. */
  | 'SPONSOR_UNREACHABLE'
  /** The sponsor declined and `payment.confirmSelfPay` resolved `false` or threw. */
  | 'SELF_PAY_REFUSED'
  /** The sponsor declined and the user's account can't pay the UserOp's prefund (`AA21`). */
  | 'SELF_PAY_INSUFFICIENT_FUNDS'
  /**
   * The node couldn't estimate the transaction's gas (a timeout, a rate limit, an error it words
   * its own way). The run stops before sending rather than guess a limit that may revert.
   */
  | 'GAS_ESTIMATE_UNAVAILABLE'

/**
 * A publish transaction wasn't sent because nobody could pay its gas, or its gas couldn't be
 * estimated (`GAS_ESTIMATE_UNAVAILABLE`). Nothing reached the chain,
 * so a retry sends again; uploads already made are reused.
 */
export class PublishGasError extends Error {
  constructor(
    message: string,
    public readonly code: PublishGasErrorCode,
    /** The account whose gas was to be sponsored. */
    public readonly address: string,
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'PublishGasError'
  }
}

export type PublishServiceUnreachableCode =
  /** The ERC-4337 bundler that sends the publish UserOp. */
  | 'BUNDLER_UNREACHABLE'
  /** The publish chain's RPC. */
  | 'RPC_UNREACHABLE'
  /** The Arweave upload API (`uploadApiBaseUrl`). */
  | 'UPLOAD_SERVICE_UNREACHABLE'

const SERVICE_NAMES: Record<PublishServiceUnreachableCode, string> = {
  BUNDLER_UNREACHABLE: 'bundler',
  RPC_UNREACHABLE: 'chain RPC',
  UPLOAD_SERVICE_UNREACHABLE: 'upload API',
}

/**
 * A request in a publish got no response: the connection failed or timed out, with no HTTP status.
 * `cause` is the error the request threw. A service that answers with an error, a 5xx included,
 * isn't this error.
 */
export class PublishServiceUnreachableError extends Error {
  constructor(
    public readonly code: PublishServiceUnreachableCode,
    /** The URL that gave no response, with credentials, API keys and client ids removed. */
    public readonly url: string,
    /**
     * Whether the bundler had accepted the publish UserOp: `false` when the failure came before
     * `eth_sendUserOperation`, `true` when it came while waiting for the receipt, `undefined` when
     * Seed can't tell (no answer to `eth_sendUserOperation`, a send through a thirdweb account, a
     * request that isn't a UserOp's).
     */
    public readonly userOpSent: boolean | undefined,
    cause: unknown,
  ) {
    super(
      `The ${SERVICE_NAMES[code]} at ${url} didn't respond. ` +
        (userOpSent === false
          ? 'The publish UserOp was not sent.'
          : userOpSent === true
            ? 'The publish UserOp was sent; a retry checks whether it landed before sending again.'
            : code === 'UPLOAD_SERVICE_UNREACHABLE'
              ? 'A retry uploads again.'
              : 'It may have been sent; a retry checks the chain before sending again.'),
      { cause },
    )
    this.name = 'PublishServiceUnreachableError'
  }
}

/** True when `e` is a {@link PublishServiceUnreachableError}, also in its JSON form after a restore. */
export function isPublishServiceUnreachableError(e: unknown): e is PublishServiceUnreachableError {
  if (e instanceof PublishServiceUnreachableError) return true
  if (typeof e !== 'object' || e === null) return false
  const o = e as { name?: unknown; code?: unknown; url?: unknown }
  return (
    o.name === 'PublishServiceUnreachableError' &&
    typeof o.url === 'string' &&
    typeof o.code === 'string' &&
    o.code in SERVICE_NAMES
  )
}

/** True when `e` is a {@link PublishGasError}, also across duplicate bundled class identities. */
export function isPublishGasError(e: unknown): e is PublishGasError {
  if (e instanceof PublishGasError) return true
  if (typeof e !== 'object' || e === null) return false
  const o = e as { name?: string; code?: unknown }
  return o.name === 'PublishGasError' && typeof o.code === 'string'
}

/**
 * True when `e` is a managed-account publish error. Uses `name` + `code` as a fallback
 * when `instanceof` fails across duplicate bundled class identities.
 */
export function isManagedAccountPublishError(e: unknown): e is ManagedAccountPublishError {
  if (e instanceof ManagedAccountPublishError) return true
  if (typeof e !== 'object' || e === null) return false
  const o = e as { name?: string; code?: unknown }
  return o.name === 'ManagedAccountPublishError' && typeof o.code === 'string'
}

export type Eip7702ModularAccountPublishErrorCode =
  | 'EIP7702_MODULAR_ACCOUNT_UNAVAILABLE'
  | 'EIP7702_MODULAR_NOT_UPGRADED'
  | 'EIP7702_MODULAR_DEPLOY_FAILED'
  | 'EIP7702_MODULAR_NOT_CONFIRMED'
  /**
   * The EOA is delegated (EIP-7702) to an account other than the publish sender's, such as a
   * wallet vendor's. Publish doesn't re-delegate it; the message names the current delegate.
   */
  | 'EIP7702_DELEGATED_ELSEWHERE'

/**
 * Thrown when the in-app modular (EIP-7702) wallet is missing, not upgraded on-chain, or deploy/bootstrap failed.
 */
export class Eip7702ModularAccountPublishError extends Error {
  public readonly underlyingCause?: unknown

  constructor(
    message: string,
    public readonly code: Eip7702ModularAccountPublishErrorCode,
    public readonly modularAddress?: string,
    underlyingCause?: unknown,
  ) {
    const extra =
      underlyingCause != null && underlyingCause !== ''
        ? ` (${stringifyUnderlyingCause(underlyingCause)})`
        : ''
    super(message + extra)
    this.name = 'Eip7702ModularAccountPublishError'
    this.underlyingCause = underlyingCause
  }
}

const eip7702ModularCodes: Eip7702ModularAccountPublishErrorCode[] = [
  'EIP7702_MODULAR_ACCOUNT_UNAVAILABLE',
  'EIP7702_MODULAR_NOT_UPGRADED',
  'EIP7702_MODULAR_DEPLOY_FAILED',
  'EIP7702_MODULAR_NOT_CONFIRMED',
  'EIP7702_DELEGATED_ELSEWHERE',
]

export function isEip7702ModularAccountPublishError(e: unknown): e is Eip7702ModularAccountPublishError {
  if (e instanceof Eip7702ModularAccountPublishError) return true
  if (typeof e !== 'object' || e === null) return false
  const o = e as { name?: string; code?: unknown }
  return (
    o.name === 'Eip7702ModularAccountPublishError' &&
    typeof o.code === 'string' &&
    (eip7702ModularCodes as string[]).includes(o.code)
  )
}

/**
 * True when the RPC/contract error indicates the account is **not** Thirdweb ModularCore
 * (no Router / `getInstalledModules`), e.g. default EIP-4337 smart accounts.
 * Includes viem "Cannot decode zero data" when `eth_call` returns `0x` for a missing Router view.
 */
export function isRouterNonModularCoreAccountError(cause: unknown): boolean {
  const msg = stringifyUnderlyingCause(cause)
  if (/Router:\s*function does not exist/i.test(msg)) return true
  if (/Cannot decode zero data\s*\(\s*["']0x["']\s*\)/i.test(msg)) return true
  return false
}

/**
 * A publish attested its properties, then failed to revoke the ones it retracts
 * (`clear({ retract: true })`). The new attestations are in place; the actor waits in
 * `retractionFailureRecoverable` for `PublishManager.retryAttestations(seedLocalId)`, which sends
 * only the revocation again.
 */
export class PublishRetractionError extends Error {
  readonly code = 'PUBLISH_RETRACTION_FAILED'
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'PublishRetractionError'
  }
}

function formatMiB(bytes: number): string {
  return `${(bytes / 2 ** 20).toFixed(1)} MiB`
}

/**
 * A publish's uploads add up to more than `maxUploadBytes` (PublishConfig or CreatePublishOptions,
 * default 100 MiB). Thrown in the checking step, before any file is read or anything is sent.
 */
export class UploadTooLargeError extends Error {
  readonly code = 'UPLOAD_TOO_LARGE'
  readonly uploadBytes: number
  readonly maxUploadBytes: number

  constructor(readonly estimate: import('./services/publishCost/uploadEstimate').UploadEstimate) {
    super(
      `This publish uploads ${formatMiB(estimate.uploadBytes)}, over the ${formatMiB(estimate.maxUploadBytes)} limit. ` +
        'Raise maxUploadBytes in the publish config or options to allow it.',
    )
    this.name = 'UploadTooLargeError'
    this.uploadBytes = estimate.uploadBytes
    this.maxUploadBytes = estimate.maxUploadBytes
  }
}

/**
 * A publish's uploads are over `confirmUploadAboveBytes` (default 25 MiB), or would use more than
 * a quarter of the device's memory, and the publish wasn't given `confirmUpload: true`. Show the
 * user `estimate` and publish again with `confirmUpload: true` if they agree.
 */
export class UploadNeedsConfirmError extends Error {
  readonly code = 'UPLOAD_NEEDS_CONFIRM'

  constructor(readonly estimate: import('./services/publishCost/uploadEstimate').UploadEstimate) {
    super(
      `This publish uploads ${formatMiB(estimate.uploadBytes)} (about ${estimate.uploadSeconds} s at ` +
        `${estimate.uplinkBitsPerSecond / 1e6} Mbit/s). Publish again with confirmUpload: true to go ahead.`,
    )
    this.name = 'UploadNeedsConfirmError'
  }
}

/**
 * The ethers wallet has no `authorize` (added in ethers 6.14), so it can't sign the EIP-7702
 * authorization a first send from an EOA needs. Upgrade the app's ethers to 6.14 or later.
 */
export class EthersAuthorizeUnsupportedError extends Error {
  readonly code = 'ETHERS_AUTHORIZE_UNSUPPORTED'

  constructor(readonly address: string) {
    super(
      `The ethers wallet ${address} has no authorize(), so it can't sign an EIP-7702 authorization. ` +
        'Upgrade ethers to 6.14 or later.',
    )
    this.name = 'EthersAuthorizeUnsupportedError'
  }
}

/**
 * A publish has no wallet: none on the run and none registered. Thrown in the checking step, before
 * anything is uploaded or sent. Connect one (useSeedWallet().connect, or setPublishWallet) and
 * publish again.
 */
export class PublishWalletMissingError extends Error {
  readonly code = 'PUBLISH_WALLET_MISSING'

  constructor() {
    super('No publish wallet is connected. Connect one (useSeedWallet().connect, or setPublishWallet) before publishing.')
    this.name = 'PublishWalletMissingError'
  }
}

/**
 * The anchor schema isn't registered on this chain. A session key can't register it: call
 * `ensureArchiveAnchorSchema` once with any other wallet (ADR 0035).
 */
export class ArchiveAnchorSchemaNotRegisteredError extends Error {
  readonly code = 'ARCHIVE_ANCHOR_SCHEMA_NOT_REGISTERED'
  constructor() {
    super('The archive anchor schema is not registered on this chain. Call ensureArchiveAnchorSchema once with any wallet that isn\'t a session key.')
    this.name = 'ArchiveAnchorSchemaNotRegisteredError'
  }
}

export class LicenseOfferSchemaNotRegisteredError extends Error {
  readonly code = 'LICENSE_OFFER_SCHEMA_NOT_REGISTERED'
  constructor() {
    super('The license offer schema is not registered on this chain. Call ensureLicenseOfferSchema once with any wallet that isn\'t a session key.')
    this.name = 'LicenseOfferSchemaNotRegisteredError'
  }
}

/** A `licenseOffer` publish option that can't be attested. Nothing was uploaded or sent. */
export class InvalidLicenseOfferError extends Error {
  readonly code = 'INVALID_LICENSE_OFFER'
  constructor(message: string) {
    super(message)
    this.name = 'InvalidLicenseOfferError'
  }
}

export class EncryptionKeySchemaNotRegisteredError extends Error {
  readonly code = 'ENCRYPTION_KEY_SCHEMA_NOT_REGISTERED'
  constructor() {
    super('The encryption key schema is not registered on this chain. Call ensureEncryptionKeySchema once with any wallet that isn\'t a session key.')
    this.name = 'EncryptionKeySchemaNotRegisteredError'
  }
}

export type EncryptionIdentityErrorCode =
  | 'NO_REGISTRATION'
  | 'NO_KEYSTORE'
  | 'KEYSTORE_UNAVAILABLE'
  | 'KEYSTORE_MISMATCH'

/**
 * `openEncryptionIdentity` found no keystore manifest to unlock:
 * - `NO_REGISTRATION`: the account has no encryption key registration that EAS on chain confirms.
 * - `NO_KEYSTORE`: the registration names no manifest.
 * - `KEYSTORE_UNAVAILABLE`: a gateway didn't return the manifest and none had it. Try again later.
 * - `KEYSTORE_MISMATCH`: every gateway asked answered with something other than this key's manifest.
 *
 * An unlock that doesn't open the manifest is an `EnvelopeError` from `@seedprotocol/encryption`.
 */
export class EncryptionIdentityError extends Error {
  /** The registration attestation, when one was found. */
  readonly registrationUid?: string
  readonly keyId?: string
  /** Arweave transaction id of the manifest. */
  readonly keystoreTx?: string
  constructor(
    readonly code: EncryptionIdentityErrorCode,
    message: string,
    registration?: { uid: string; keyId: string; keystoreTx: string },
  ) {
    super(message)
    this.name = 'EncryptionIdentityError'
    this.registrationUid = registration?.uid
    this.keyId = registration?.keyId
    this.keystoreTx = registration?.keystoreTx
  }
}

/** The Inclusion or Staff schema isn't registered on the publish chain. */
export class PairSchemaNotRegisteredError extends Error {
  readonly code = 'PAIR_SCHEMA_NOT_REGISTERED'
  constructor(readonly schemaName: string) {
    super(
      `The ${schemaName} schema is not registered on this chain. Call ensureInclusionSchema or ensureStaffSchema once with any wallet that isn't a session key.`,
    )
    this.name = 'PairSchemaNotRegisteredError'
  }
}

/** A claim Ask or Claim was sent before its schema was registered on the publish chain. */
export class ClaimSchemaNotRegisteredError extends Error {
  readonly code = 'CLAIM_SCHEMA_NOT_REGISTERED'
  constructor(readonly schemaName: string) {
    super(`The ${schemaName} schema is not registered on this chain. Call ensureClaimSchemas once with any wallet that isn't a session key.`)
    this.name = 'ClaimSchemaNotRegisteredError'
  }
}

/** What an interrupted `anchorArchive` already uploaded. Plain data, so a job can store it. */
export type ArchiveAnchorResume = {
  /** The bag these uploads belong to. A retry that builds another bag ignores them. */
  tagmanifestSha256: string
  /** Bag path to transaction id. */
  transactions: Record<string, string>
  manifestTx?: string
}

/**
 * `anchorArchive` failed after uploading. Retry with `resumeFrom: error.resume`. `cause` is what
 * went wrong. A batch that failed part way isn't in `resume`, because which items landed isn't known.
 */
export class ArchiveAnchorInterruptedError extends Error {
  readonly code = 'ARCHIVE_ANCHOR_INTERRUPTED'
  readonly resume: ArchiveAnchorResume
  constructor(resume: ArchiveAnchorResume, cause: unknown) {
    super(`anchorArchive stopped after uploading: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    this.name = 'ArchiveAnchorInterruptedError'
    this.resume = resume
  }
}
