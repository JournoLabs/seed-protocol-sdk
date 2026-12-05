import { SchemaEncoder, ZERO_BYTES32 } from '@ethereum-attestation-service/eas-sdk'
import {
  INCLUSION_SCHEMA_DEF,
  INCLUSION_SCHEMA_NAME,
  INCLUSION_SCHEMA_UID,
  STAFF_SCHEMA_DEF,
  STAFF_SCHEMA_NAME,
  STAFF_SCHEMA_UID,
  VERSION_SCHEMA_UID,
} from '@seedprotocol/eas'
import { PairSchemaNotRegisteredError } from '~/errors'
import {
  attestRecord,
  decodeFields,
  ensureSchema,
  readLive,
  requireSchema as requireRegistered,
  revokeRecord,
  sameAddress,
  senderFor as senderAs,
  uidParam,
  type Hex,
} from '~/helpers/easRecords'
import type { PublishWallet, SeedTxSender } from '~/helpers/seedSigner'

export {
  INCLUSION_SCHEMA_DEF,
  INCLUSION_SCHEMA_NAME,
  INCLUSION_SCHEMA_UID,
  STAFF_SCHEMA_DEF,
  STAFF_SCHEMA_NAME,
  STAFF_SCHEMA_UID,
}

/** What a half helper returns: the new attestation and the values it was sent with. */
export type AttestPairHalfResult = {
  uid: Hex
  schemaUid: Hex
  /** The attester of the other side's seed. */
  recipient: Hex
  /** The half this one answers or updates, or zero. */
  refUid: Hex
}

export type AttestInclusionHalfParams = {
  /** Sends as the half's attester: the account itself, never an automation session key. */
  wallet?: PublishWallet
  publicationUid: string
  postUid: string
} & (
  | {
      /** By the post seed's attester. Names no Version: the author agrees to be in the publication. */
      half: 'author'
      /** The owner half this one answers. Omit to make an offer. */
      refUid?: string
    }
  | {
      /** By the publication seed's attester. */
      half: 'owner'
      /** The Version of the post the owner pins: live, by the post seed's attester. */
      versionUid: string
      /** The author half this one answers or updates. Omit to make an ask. */
      refUid?: string
    }
)

export type AttestStaffHalfParams = {
  /** Sends as the half's attester: the account itself, never an automation session key. */
  wallet?: PublishWallet
  publicationUid: string
  identityUid: string
} & (
  | {
      /** By the publication seed's attester: the ask. */
      half: 'owner'
    }
  | {
      /** By the identity seed's attester: the agreement. */
      half: 'person'
      /** The owner half this one answers. */
      refUid: string
    }
)

export type RevokePairHalfParams = {
  /** Sends as the half's attester. */
  wallet?: PublishWallet
  uid: string
}

const senderFor = (wallet: PublishWallet | undefined, attester: string, half: string, seed: string) =>
  senderAs(wallet, attester, `the ${half} half is attested by the ${seed} seed's attester`)

const requireSchema = (schemaUid: string, schemaName: string) =>
  requireRegistered(schemaUid, () => new PairSchemaNotRegisteredError(schemaName))

async function attest(wallet: PublishWallet, schemaUid: Hex, recipient: Hex, refUid: Hex, data: Hex): Promise<AttestPairHalfResult> {
  return { uid: await attestRecord(wallet, schemaUid, recipient, refUid, data), schemaUid, recipient, refUid }
}

const revokeHalf = (params: RevokePairHalfParams, schemaUid: string, schemaLabel: string) =>
  revokeRecord(params, schemaUid, `${schemaLabel} half`, 'half')

/** Both seeds, live and with different attesters. */
async function readSides(left: { uid: Hex; what: string }, right: { uid: Hex; what: string }) {
  const [a, b] = await Promise.all([readLive(left.uid, `The ${left.what} seed`), readLive(right.uid, `The ${right.what} seed`)])
  if (sameAddress(a.attester, b.attester)) {
    throw new Error(
      `The ${left.what} and the ${right.what} have the same attester, ${a.attester}. A pair needs two sides; the owner's own ${right.what} needs no halves.`,
    )
  }
  return [a, b] as const
}

export function encodeInclusionData(fields: { publicationUid: string; postUid: string; versionUid?: string }): Hex {
  return new SchemaEncoder(INCLUSION_SCHEMA_DEF).encodeData([
    { name: 'publication', value: fields.publicationUid, type: 'bytes32' },
    { name: 'post', value: fields.postUid, type: 'bytes32' },
    { name: 'version', value: fields.versionUid ?? ZERO_BYTES32, type: 'bytes32' },
  ]) as Hex
}

export function encodeStaffData(fields: { publicationUid: string; identityUid: string }): Hex {
  return new SchemaEncoder(STAFF_SCHEMA_DEF).encodeData([
    { name: 'publication', value: fields.publicationUid, type: 'bytes32' },
    { name: 'identity', value: fields.identityUid, type: 'bytes32' },
  ]) as Hex
}

/**
 * Attests one half of an Inclusion of a post in a publication. The author half is by the post
 * seed's attester; the owner half by the publication seed's attester, naming the Version it pins.
 * The half's recipient is the other side's seed attester, and its refUID the half it answers.
 *
 * Reads the seeds, the Version and the referenced half from the chain and refuses before sending
 * when the wallet isn't the half's attester, both seeds have one attester, the Version isn't a
 * live Version of the post by its attester, or the referenced half isn't a live Inclusion half
 * from the other side naming the same publication and post. Throws
 * {@link PairSchemaNotRegisteredError} when the schema is missing.
 */
export async function attestInclusionHalf(params: AttestInclusionHalfParams): Promise<AttestPairHalfResult> {
  const publicationUid = uidParam(params.publicationUid, 'publicationUid')
  const postUid = uidParam(params.postUid, 'postUid')
  const refUid = params.refUid === undefined ? (ZERO_BYTES32 as Hex) : uidParam(params.refUid, 'refUid')
  const versionUid = params.half === 'owner' ? uidParam(params.versionUid, 'versionUid') : undefined
  if (params.half === 'author' && 'versionUid' in params && (params as { versionUid?: unknown }).versionUid !== undefined) {
    throw new Error('An author half names no Version: the owner half pins the Version.')
  }

  const [publication, post] = await readSides({ uid: publicationUid, what: 'publication' }, { uid: postUid, what: 'post' })
  const [own, other] = params.half === 'author' ? [post, publication] : [publication, post]
  const wallet = senderFor(params.wallet, own.attester, params.half, params.half === 'author' ? 'post' : 'publication')

  if (versionUid) {
    const version = await readLive(versionUid, 'The Version')
    if (
      version.schema.toLowerCase() !== VERSION_SCHEMA_UID ||
      version.refUID.toLowerCase() !== postUid ||
      !sameAddress(version.attester, post.attester)
    ) {
      throw new Error(`${versionUid} is not a Version of post ${postUid} by its attester, ${post.attester}.`)
    }
  }

  if (refUid !== ZERO_BYTES32) {
    const otherHalf = params.half === 'author' ? 'owner' : 'author'
    const referenced = await readLive(refUid, `The ${otherHalf} half`)
    const fields = referenced.schema.toLowerCase() === INCLUSION_SCHEMA_UID ? decodeFields(INCLUSION_SCHEMA_DEF, referenced.data) : undefined
    if (
      !fields ||
      !sameAddress(referenced.attester, other.attester) ||
      fields.publication !== publicationUid ||
      fields.post !== postUid
    ) {
      throw new Error(
        `${refUid} is not an Inclusion ${otherHalf} half by ${other.attester} for publication ${publicationUid} and post ${postUid}.`,
      )
    }
  }

  await requireSchema(INCLUSION_SCHEMA_UID, INCLUSION_SCHEMA_NAME)
  return attest(
    wallet,
    INCLUSION_SCHEMA_UID as Hex,
    other.attester.toLowerCase() as Hex,
    refUid,
    encodeInclusionData({ publicationUid, postUid, versionUid }),
  )
}

/**
 * Attests one half of Staff: an identity named in a publication. The owner half (the ask) is by
 * the publication seed's attester, with refUID zero; the person half by the identity seed's
 * attester, answering the owner half. The half's recipient is the other side's seed attester.
 *
 * Refuses before sending when the wallet isn't the half's attester, both seeds have one attester,
 * or the owner half a person half answers isn't a live Staff owner half by the publication's
 * attester naming the same publication and identity. Throws {@link PairSchemaNotRegisteredError}
 * when the schema is missing.
 */
export async function attestStaffHalf(params: AttestStaffHalfParams): Promise<AttestPairHalfResult> {
  const publicationUid = uidParam(params.publicationUid, 'publicationUid')
  const identityUid = uidParam(params.identityUid, 'identityUid')
  const refUid = params.half === 'person' ? uidParam(params.refUid ?? '', 'refUid') : (ZERO_BYTES32 as Hex)

  const [publication, identity] = await readSides({ uid: publicationUid, what: 'publication' }, { uid: identityUid, what: 'identity' })
  const [own, other] = params.half === 'person' ? [identity, publication] : [publication, identity]
  const wallet = senderFor(params.wallet, own.attester, params.half, params.half === 'person' ? 'identity' : 'publication')

  if (params.half === 'person') {
    const ask = await readLive(refUid, 'The owner half')
    const fields = ask.schema.toLowerCase() === STAFF_SCHEMA_UID ? decodeFields(STAFF_SCHEMA_DEF, ask.data) : undefined
    if (!fields || !sameAddress(ask.attester, publication.attester) || fields.publication !== publicationUid || fields.identity !== identityUid) {
      throw new Error(
        `${refUid} is not a Staff owner half by ${publication.attester} for publication ${publicationUid} and identity ${identityUid}.`,
      )
    }
  }

  await requireSchema(STAFF_SCHEMA_UID, STAFF_SCHEMA_NAME)
  return attest(wallet, STAFF_SCHEMA_UID as Hex, other.attester.toLowerCase() as Hex, refUid, encodeStaffData({ publicationUid, identityUid }))
}

/** Revokes an Inclusion half, which ends the pair. Only the half's attester can. */
export async function revokeInclusionHalf(params: RevokePairHalfParams): Promise<void> {
  await revokeHalf(params, INCLUSION_SCHEMA_UID, 'Inclusion')
}

/** Revokes a Staff half, which ends the pair. Only the half's attester can. */
export async function revokeStaffHalf(params: RevokePairHalfParams): Promise<void> {
  await revokeHalf(params, STAFF_SCHEMA_UID, 'Staff')
}

/**
 * Registers the Inclusion schema and names it, once per chain, if it's missing. Needs a wallet
 * that can call SchemaRegistry: a session key can't.
 */
export async function ensureInclusionSchema(account: PublishWallet | SeedTxSender): Promise<Hex> {
  return ensureSchema(account, INCLUSION_SCHEMA_DEF, INCLUSION_SCHEMA_UID, INCLUSION_SCHEMA_NAME)
}

/**
 * Registers the Staff schema and names it, once per chain, if it's missing. Needs a wallet that can
 * call SchemaRegistry: a session key can't.
 */
export async function ensureStaffSchema(account: PublishWallet | SeedTxSender): Promise<Hex> {
  return ensureSchema(account, STAFF_SCHEMA_DEF, STAFF_SCHEMA_UID, STAFF_SCHEMA_NAME)
}
