import type { EncryptionIdentity, KeystoreUnlock } from '@seedprotocol/encryption'
import { ZERO_BYTES32, bytes32ToArweaveTxId, checksumAddresses, ensureEasPlatform, getEncryptionKeysFromEas, type EncryptionKeyRegistration } from '@seedprotocol/eas'
import { readArweaveRawAcrossGateways } from '@seedprotocol/sdk'
import { EncryptionIdentityError } from '~/errors'
import { getPublishViemChain } from '~/helpers/chainConfig'
import {
  MAX_KEYSTORE_MANIFEST_BYTES,
  getVerifiedEncryptionKey,
  isKeystoreManifestFor,
  isUsableKey,
  registrationStatusOnChain,
} from './index'

export type OpenEncryptionIdentityInput = {
  /** The account that registered the key: the attester. */
  account: string
  /** The authenticator to unlock with: a recovery phrase, `passkeyPrf()` or an EOA's `signMessage`. */
  unlock: KeystoreUnlock
}

export type OpenedEncryptionIdentities = {
  /** The current registration's identity. Undefined when `unlock` didn't open it, or no key is live. */
  current?: EncryptionIdentity
  /** The account's other identities `unlock` opened, newest first. */
  revoked: EncryptionIdentity[]
  /** One entry per key that stayed closed: its newest registration and why. */
  unopened: { registration: EncryptionKeyRegistration; error: unknown }[]
}

const NO_KEYSTORE_TX = bytes32ToArweaveTxId(ZERO_BYTES32)

/** The bytes of `registration`'s manifest, from the first gateway that has it. */
async function fetchManifest(registration: EncryptionKeyRegistration): Promise<Uint8Array> {
  const { keyId, keystoreTx } = registration
  if (keystoreTx === NO_KEYSTORE_TX) {
    throw new EncryptionIdentityError('NO_KEYSTORE', `The registration of encryption key ${keyId} names no keystore manifest`, registration)
  }
  // decode: false, so a registered read transform (a decryptor) never sees the manifest.
  const { bytes, attempts } = await readArweaveRawAcrossGateways(keystoreTx, {
    decode: false,
    maxBytes: MAX_KEYSTORE_MANIFEST_BYTES,
    accept: (body) => isKeystoreManifestFor(body, keyId),
  })
  if (bytes) return bytes
  // Hosts only: a gateway URL's path or query can hold an API key.
  const answers = attempts.map(({ baseUrl, outcome }) => `${new URL(baseUrl).host}: ${outcome}`).join(', ')
  const mismatch = attempts.length > 0 && attempts.every(({ outcome }) => outcome === 'refused' || outcome === 'too-large')
  throw mismatch
    ? new EncryptionIdentityError('KEYSTORE_MISMATCH', `Arweave transaction ${keystoreTx} is not a keystore manifest for ${keyId} (${answers})`, registration)
    : new EncryptionIdentityError('KEYSTORE_UNAVAILABLE', `No gateway returned keystore manifest ${keystoreTx} (${answers}). Try again later.`, registration)
}

/** `unlock`, recording in `prompt` that the user was asked and whether the prompt threw. */
function trackPrompts(unlock: KeystoreUnlock, prompt: { asked: boolean; failed: boolean }): KeystoreUnlock {
  const track = async <T>(ask: () => Promise<T>): Promise<T> => {
    prompt.asked = true
    try {
      return await ask()
    } catch (err) {
      prompt.failed = true
      throw err
    }
  }
  if ('passkey' in unlock) return { passkey: (requests) => track(() => unlock.passkey(requests)) }
  if ('signMessage' in unlock) return { signMessage: (message) => track(() => unlock.signMessage(message)) }
  return unlock
}

/**
 * The account's registrations EAS on chain confirms, revoked ones included, grouped by key id: the
 * current key's first, then newest first. Within a group the one to open first comes first.
 */
async function confirmedRegistrations(given: string) {
  const [account] = checksumAddresses([given])
  if (!account) return { groups: [], currentKeyId: undefined }
  const chainId = getPublishViemChain().id
  ensureEasPlatform()
  const listed = (await getEncryptionKeysFromEas({ attester: account, includeRevoked: true })).filter((r) => isUsableKey(r, account, chainId))
  const statuses = await Promise.all(listed.map((r) => registrationStatusOnChain(r, account)))
  const current = listed[statuses.indexOf('live')]
  const confirmed = listed.filter((r, i) => statuses[i] && r !== current)
  const groups = new Map<string, EncryptionKeyRegistration[]>()
  for (const registration of current ? [current, ...confirmed] : confirmed) {
    groups.set(registration.keyId, [...(groups.get(registration.keyId) ?? []), registration])
  }
  return { groups: [...groups.values()], currentKeyId: current?.keyId }
}

async function openAll({ account, unlock }: OpenEncryptionIdentityInput): Promise<OpenedEncryptionIdentities> {
  const { openKeystoreManifest } = await import('@seedprotocol/encryption')
  const { groups, currentKeyId } = await confirmedRegistrations(account)
  if (groups.length === 0) throw noRegistration(account)

  // Everything is fetched before the first prompt, so the prompts follow each other.
  const fetched = await Promise.all(
    groups.map((group) =>
      Promise.all(
        group.map(async (registration) => ({
          registration,
          result: await fetchManifest(registration).then(
            (manifest) => ({ manifest }),
            (error: unknown) => ({ error }),
          ),
        })),
      ),
    ),
  )

  const opened: OpenedEncryptionIdentities = { revoked: [], unopened: [] }
  let rejected: { error: unknown } | undefined
  for (const group of fetched) {
    const { registration: newest } = group[0]!
    const errors: unknown[] = rejected ? [rejected.error] : []
    let identity: EncryptionIdentity | undefined
    const prompt = { asked: false, failed: false }
    const tracked = trackPrompts(unlock, prompt)
    for (const { result } of rejected ? [] : group) {
      if ('error' in result) {
        errors.push(result.error)
        continue
      }
      try {
        identity = await openKeystoreManifest(result.manifest, tracked, { expectKeyId: newest.keyId })
        break
      } catch (error) {
        errors.push(error)
        if (prompt.failed) rejected = { error }
        // The user answered for this key: its earlier manifests don't ask again.
        if (prompt.asked) break
      }
    }
    if (!identity) opened.unopened.push({ registration: newest, error: prompt.failed ? rejected!.error : errors[0] })
    else if (newest.keyId === currentKeyId) opened.current = identity
    else opened.revoked.push(identity)
  }
  if (!opened.current && opened.revoked.length === 0) throw opened.unopened[0]!.error
  return opened
}

function noRegistration(account: string): EncryptionIdentityError {
  return new EncryptionIdentityError('NO_REGISTRATION', `${account} has no encryption key registration that EAS on the publish chain confirms`)
}

/**
 * Opens the encryption identity `account` registered, on a device that doesn't hold it: finds the
 * current registration as {@link getVerifiedEncryptionKey} does, reads its keystore manifest from
 * Arweave and unlocks it, checking the identity against the registered key id. Doesn't save it; see
 * `saveIdentityOnDevice` in `@seedprotocol/encryption`.
 *
 * Throws {@link EncryptionIdentityError} when there is no registration or its manifest can't be
 * read, `EnvelopeError` with code `NO_KEY` when `unlock` doesn't open it, and whatever a rejected
 * passkey or wallet prompt throws.
 *
 * With `includeRevoked`, also opens the account's revoked keys, which older Versions are encrypted
 * to. A passkey or wallet is asked for each key in turn, because each manifest has its own salt; a
 * prompt that throws stops the rest. One authenticator may not open every key, for example a
 * recovery phrase from before a rotation, so it returns what opened and lists the others in
 * `unopened`. It throws only when nothing opened.
 *
 * Reads the publish chain from `initPublish`'s config, so call `initPublish` first.
 */
export async function openEncryptionIdentity(input: OpenEncryptionIdentityInput & { includeRevoked: true }): Promise<OpenedEncryptionIdentities>
export async function openEncryptionIdentity(input: OpenEncryptionIdentityInput & { includeRevoked?: false }): Promise<EncryptionIdentity>
export async function openEncryptionIdentity({
  account,
  unlock,
  includeRevoked = false,
}: OpenEncryptionIdentityInput & { includeRevoked?: boolean }): Promise<EncryptionIdentity | OpenedEncryptionIdentities> {
  const { openKeystoreManifest, recoveryKeyFromPhrase } = await import('@seedprotocol/encryption')
  // Refuses a malformed phrase before any request.
  if ('recoveryPhrase' in unlock) await recoveryKeyFromPhrase(unlock.recoveryPhrase)
  if (includeRevoked) return openAll({ account, unlock })

  const registration = await getVerifiedEncryptionKey({ account })
  if (!registration) throw noRegistration(account)
  return openKeystoreManifest(await fetchManifest(registration), unlock, { expectKeyId: registration.keyId })
}
