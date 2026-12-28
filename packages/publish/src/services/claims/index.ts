import {
  CLAIM_ASK_SCHEMA_DEF,
  CLAIM_ASK_SCHEMA_NAME,
  CLAIM_ASK_SCHEMA_UID,
  CLAIM_SCHEMA_DEF,
  CLAIM_SCHEMA_NAME,
  CLAIM_SCHEMA_UID,
  claimKeyDigest,
  decodeClaim,
  encodeEasData,
  ensureEasPlatform,
  getAttestationsFromEas,
  seedSchemaModelName,
  ZERO_BYTES32,
} from '@seedprotocol/eas'
import { recoverMessageAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { ClaimSchemaNotRegisteredError } from '~/errors'
import { ZERO_ADDRESS } from '~/helpers/easDirect'
import {
  attestRecord,
  decodeFields,
  ensureSchema,
  readLive,
  requireSchema,
  revokeRecord,
  sameAddress,
  senderFor,
  uidParam,
  type Hex,
  type OnChainAttestation,
} from '~/helpers/easRecords'
import { getSchemaRecord } from '~/helpers/schemaRegistry'
import type { PublishWallet, SeedTxSender } from '~/helpers/seedSigner'

export {
  CLAIM_ASK_SCHEMA_DEF,
  CLAIM_ASK_SCHEMA_NAME,
  CLAIM_ASK_SCHEMA_UID,
  CLAIM_SCHEMA_DEF,
  CLAIM_SCHEMA_NAME,
  CLAIM_SCHEMA_UID,
}

export type AttestClaimAskParams = {
  /** Sends as the stand-in seed's attester: the account itself, never an automation session key. */
  wallet?: PublishWallet
  standInUid: string
}

export type AttestClaimAskResult = {
  uid: Hex
  /**
   * The one-off key's private key. Put it only in the link the contributor opens (after the `#`,
   * so no host receives it); whoever holds it can claim the stand-in once.
   */
  askKey: Hex
}

export type AttestClaimParams = {
  /** Sends as the identity seed's attester: the account itself, never an automation session key. */
  wallet?: PublishWallet
  identityUid: string
} & (
  | {
      /** The Ask this Claim answers. */
      askUid: string
      /** The private key from the Ask's link. */
      askKey: Hex
    }
  | {
      /** The stand-in its own attester claims for an identity of theirs; no Ask. */
      standInUid: string
    }
)

export type RevokeClaimParams = {
  /** Sends as the Ask's or the Claim's attester. */
  wallet?: PublishWallet
  uid: string
}

export function encodeClaimAskData(key: string): Hex {
  return encodeEasData(CLAIM_ASK_SCHEMA_DEF, [{ name: 'key', value: key, type: 'address' }]) as Hex
}

export function encodeClaimData(fields: { identityUid: string; keySignature?: Hex }): Hex {
  return encodeEasData(CLAIM_SCHEMA_DEF, [
    { name: 'identity', value: fields.identityUid, type: 'bytes32' },
    { name: 'key_signature', value: fields.keySignature ?? '0x', type: 'bytes' },
  ]) as Hex
}

/** The Ask key's signature for a Claim: an EIP-191 personal signature of `claimKeyDigest`. */
export async function claimKeySignature(fields: { askKey: Hex; askUid: string; identityUid: string; attester: string }): Promise<Hex> {
  const digest = claimKeyDigest({ askUid: fields.askUid, identityUid: fields.identityUid, attester: fields.attester })
  return privateKeyToAccount(fields.askKey).signMessage({ message: { raw: digest } })
}

/** The live Seed `uid`, or an error naming `what`: readers count a claim only between Seeds. */
async function readLiveSeed(uid: Hex, what: string): Promise<OnChainAttestation> {
  const record = await readLive(uid, what)
  const definition = record.refUID === ZERO_BYTES32 ? (await getSchemaRecord(record.schema))?.schema : undefined
  if (!seedSchemaModelName(record.schema, definition)) {
    throw new Error(`${what} ${uid} is not a Seed, so a claim naming it wouldn't count.`)
  }
  return record
}

/**
 * The uid of a Claim on the Ask signed by `keyAddress`, revoked or not, as the EAS indexer lists it:
 * readers count only the first, so another is paid for and ignored. Undefined when the indexer
 * lists none, or can't be read (logged): the Claim is still valid if it is the first.
 */
async function signedClaimOn(askUid: Hex, keyAddress: string): Promise<string | undefined> {
  ensureEasPlatform()
  let listed: Awaited<ReturnType<typeof getAttestationsFromEas>>
  try {
    listed = await getAttestationsFromEas({ schemaUids: [CLAIM_SCHEMA_UID], refUIDs: [askUid] })
  } catch (err) {
    console.warn(`[@seedprotocol/publish] attestClaim: could not check whether Ask ${askUid} already has a Claim`, err)
    return undefined
  }
  for (const claim of listed) {
    const data = decodeClaim(claim)
    // Readers take 65-byte signatures only.
    if (data?.keySignature.length !== 2 + 65 * 2) continue
    const digest = claimKeyDigest({ askUid, identityUid: data.identity, attester: claim.attester })
    const signer = await recoverMessageAddress({ message: { raw: digest }, signature: data.keySignature as Hex }).catch(() => '')
    if (sameAddress(signer, keyAddress)) return claim.id
  }
  return undefined
}

/**
 * Asks someone to claim a stand-in. Attested by the stand-in seed's attester, refUID the
 * stand-in, naming the address of a fresh one-off key; returns that key's private key for the
 * link. Revoke the Ask ({@link revokeClaimAsk}) to end a claim made from it, or to cancel it.
 *
 * Refuses before sending when the stand-in isn't a live Seed or the wallet isn't its attester. Throws
 * {@link ClaimSchemaNotRegisteredError} when the schema is missing.
 */
export async function attestClaimAsk(params: AttestClaimAskParams): Promise<AttestClaimAskResult> {
  const standInUid = uidParam(params.standInUid, 'standInUid')
  const standIn = await readLiveSeed(standInUid, 'The stand-in seed')
  const wallet = senderFor(params.wallet, standIn.attester, "an Ask is attested by the stand-in seed's attester")
  await requireSchema(CLAIM_ASK_SCHEMA_UID, () => new ClaimSchemaNotRegisteredError(CLAIM_ASK_SCHEMA_NAME))
  const askKey = generatePrivateKey()
  const uid = await attestRecord(
    wallet,
    CLAIM_ASK_SCHEMA_UID as Hex,
    ZERO_ADDRESS as Hex,
    standInUid,
    encodeClaimAskData(privateKeyToAccount(askKey).address),
  )
  return { uid, askKey }
}

/**
 * Claims a stand-in for an identity. Attested by the identity seed's attester; its recipient is
 * the stand-in's attester. With `askUid` and `askKey`, the Claim answers that Ask and carries the
 * key's signature ({@link claimKeySignature}). With `standInUid`, the stand-in's own attester
 * claims it for an identity of theirs, with no Ask and an empty signature.
 *
 * Refuses before sending when the identity or the stand-in isn't a live Seed; when the wallet isn't
 * the identity's attester; when the Ask isn't a live Ask by the stand-in seed's attester, `askKey`
 * isn't its key, or the EAS indexer already lists a Claim signed with that key, revoked or not (a
 * link works once); or, for a stand-in, when the wallet isn't its attester. With the indexer
 * unreachable, that last Ask check is skipped with a warning. Throws {@link ClaimSchemaNotRegisteredError} when the schema is missing.
 */
export async function attestClaim(params: AttestClaimParams): Promise<{ uid: Hex }> {
  const identityUid = uidParam(params.identityUid, 'identityUid')
  const identity = await readLiveSeed(identityUid, 'The identity seed')
  const wallet = senderFor(params.wallet, identity.attester, "a Claim is attested by the identity seed's attester")
  const attester = wallet.txSender.address

  let refUid: Hex
  let standInAttester: string
  let keySignature: Hex | undefined
  if ('askUid' in params) {
    refUid = uidParam(params.askUid, 'askUid')
    const ask = await readLive(refUid, 'The Ask')
    if (ask.schema.toLowerCase() !== CLAIM_ASK_SCHEMA_UID) throw new Error(`${refUid} is not a claim Ask.`)
    let keyAddress: string
    try {
      keyAddress = privateKeyToAccount(params.askKey).address
    } catch {
      throw new Error('askKey is not a private key. Use the key from the Ask’s link.')
    }
    if (!sameAddress(decodeFields(CLAIM_ASK_SCHEMA_DEF, ask.data).key ?? '', keyAddress)) {
      throw new Error(`askKey is not the key of Ask ${refUid}. The link may be for another Ask.`)
    }
    standInAttester = (await readLiveSeed(ask.refUID.toLowerCase() as Hex, 'The stand-in seed')).attester
    if (!sameAddress(ask.attester, standInAttester)) {
      throw new Error(`Ask ${refUid} is not by the stand-in seed's attester, ${standInAttester}, so a Claim on it wouldn't count.`)
    }
    const earlier = await signedClaimOn(refUid, keyAddress)
    if (earlier) {
      throw new Error(`Ask ${refUid} was already answered by Claim ${earlier}, and a link works once. Ask for a new link.`)
    }
    keySignature = await claimKeySignature({ askKey: params.askKey, askUid: refUid, identityUid, attester })
  } else {
    refUid = uidParam(params.standInUid, 'standInUid')
    const standIn = await readLiveSeed(refUid, 'The stand-in seed')
    if (!sameAddress(standIn.attester, attester)) {
      throw new Error(
        `Without an Ask, only the stand-in seed's attester, ${standIn.attester}, can claim it for an identity of theirs. Claim through an Ask instead.`,
      )
    }
    standInAttester = standIn.attester
  }

  await requireSchema(CLAIM_SCHEMA_UID, () => new ClaimSchemaNotRegisteredError(CLAIM_SCHEMA_NAME))
  const uid = await attestRecord(
    wallet,
    CLAIM_SCHEMA_UID as Hex,
    standInAttester.toLowerCase() as Hex,
    refUid,
    encodeClaimData({ identityUid, keySignature }),
  )
  return { uid }
}

/** Revokes a claim Ask: cancels it, or ends the claim made from it. Only the Ask's attester can. */
export async function revokeClaimAsk(params: RevokeClaimParams): Promise<void> {
  await revokeRecord(params, CLAIM_ASK_SCHEMA_UID, 'claim Ask', 'Ask')
}

/** Revokes a Claim, which gives the stand-in back. Only the Claim's attester can. */
export async function revokeClaim(params: RevokeClaimParams): Promise<void> {
  await revokeRecord(params, CLAIM_SCHEMA_UID, 'Claim', 'Claim')
}

/**
 * Registers the Ask and Claim schemas and names them, once per chain, if they're missing. Needs a
 * wallet that can call SchemaRegistry: a session key can't.
 */
export async function ensureClaimSchemas(account: PublishWallet | SeedTxSender): Promise<{ askSchemaUid: Hex; claimSchemaUid: Hex }> {
  const askSchemaUid = await ensureSchema(account, CLAIM_ASK_SCHEMA_DEF, CLAIM_ASK_SCHEMA_UID, CLAIM_ASK_SCHEMA_NAME)
  const claimSchemaUid = await ensureSchema(account, CLAIM_SCHEMA_DEF, CLAIM_SCHEMA_UID, CLAIM_SCHEMA_NAME)
  return { askSchemaUid, claimSchemaUid }
}
