import { decodeEasData, NO_EXPIRATION, ZERO_BYTES32 } from '@seedprotocol/eas'
import { getPublishConfig } from '~/config'
import { easAbi } from '~/helpers/abi/eas'
import { getPublishPublicClient, waitForPublishReceipt } from '~/helpers/chainClient'
import { getAttestedUidsFromReceipt, prepareEasAttest, prepareEasMultiRevoke, ZERO_ADDRESS } from '~/helpers/easDirect'
import { prepareNameSchemaAttestation } from '~/helpers/nameSchemaAttestation'
import { resolvePublishWallet } from '~/helpers/resolvePublishWallet'
import { getSchemaRecord, registerSchema } from '~/helpers/schemaRegistry'
import { isPublishWallet, isSeedTxSender, type PublishWallet, type SeedTxSender } from '~/helpers/seedSigner'

// Single attestations a wallet sends straight to EAS, outside a publish (Inclusion and Staff halves,
// claims, encryption keys and the like), and the registration of their schemas.

export type Hex = `0x${string}`

export type OnChainAttestation = {
  uid: Hex
  schema: Hex
  refUID: Hex
  attester: Hex
  recipient: Hex
  revocationTime: bigint
  data: Hex
}

const HEX32 = /^0x[0-9a-f]{64}$/

/** `value` as a lowercase attestation uid, or an error naming the parameter. */
export function uidParam(value: string, name: string): Hex {
  const uid = value.trim().toLowerCase()
  if (!HEX32.test(uid) || uid === ZERO_BYTES32) throw new Error(`${name} must be an attestation uid, got ${JSON.stringify(value)}`)
  return uid as Hex
}

export const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The attestation `uid` as EAS on the publish chain holds it; undefined when there is none. */
export async function readAttestation(uid: Hex): Promise<OnChainAttestation | undefined> {
  const onChain = (await getPublishPublicClient().readContract({
    address: getPublishConfig().easContractAddress as Hex,
    abi: easAbi,
    functionName: 'getAttestation',
    args: [uid],
  })) as OnChainAttestation
  return onChain.uid.toLowerCase() === uid ? onChain : undefined
}

/** The live attestation `uid`, or an error naming `what` it should have been. */
export async function readLive(uid: Hex, what: string): Promise<OnChainAttestation> {
  const onChain = await readAttestation(uid)
  if (!onChain) throw new Error(`${what} ${uid} is not on this chain.`)
  if (onChain.revocationTime !== 0n) throw new Error(`${what} ${uid} is revoked.`)
  return onChain
}

/** Decoded fields by name, values as lowercase strings. */
export function decodeFields(definition: string, data: Hex): Record<string, string> {
  return Object.fromEntries(
    decodeEasData(definition, data).map((f) => [f.name, String(f.value).toLowerCase()]),
  )
}

/**
 * The wallet, refused unless it sends as `attester` (a session key never does). `role` completes
 * the message: "This wallet sends as X, but {role}, {attester}."
 */
export function senderFor(wallet: PublishWallet | undefined, attester: string, role: string): PublishWallet {
  const resolved = resolvePublishWallet({ wallet })
  const sender = resolved.txSender.address
  if (!sameAddress(sender, attester)) {
    throw new Error(`This wallet sends as ${sender}, but ${role}, ${attester}. Send it from that account, never from a session key.`)
  }
  return resolved
}

/** Throws `missing()` when `schemaUid` isn't registered on the publish chain. */
export async function requireSchema(schemaUid: string, missing: () => Error): Promise<void> {
  if (!(await getSchemaRecord(schemaUid))) throw missing()
}

/** The sender of `account`, or an error naming the `caller` that needs one. */
export function senderOf(account: PublishWallet | SeedTxSender, caller: string): SeedTxSender {
  const sender = isPublishWallet(account) ? account.txSender : account
  if (!isSeedTxSender(sender)) throw new Error(`@seedprotocol/publish: ${caller} requires a PublishWallet or SeedTxSender`)
  return sender
}

/** Attests once from `account`, revocable, and returns the new uid. `expirationTime` is in unix seconds. */
export async function attestRecord(
  account: PublishWallet | SeedTxSender,
  schemaUid: Hex,
  recipient: Hex,
  refUid: Hex,
  data: Hex,
  expirationTime: number | bigint = NO_EXPIRATION,
): Promise<Hex> {
  const sender = senderOf(account, 'attesting')
  const { transactionHash } = await sender.sendTransaction(
    prepareEasAttest({
      schema: schemaUid,
      data: { recipient, expirationTime: BigInt(expirationTime), revocable: true, refUID: refUid, data, value: 0n },
    }),
  )
  const receipt = await waitForPublishReceipt(transactionHash)
  const attested = getAttestedUidsFromReceipt(receipt, getPublishConfig().easContractAddress, sender.address)
  const created = attested.find((a) => a.schemaUid.toLowerCase() === schemaUid.toLowerCase())
  if (!created) throw new Error(`Transaction ${transactionHash} made no attestation under ${schemaUid} from ${sender.address}`)
  return created.uid.toLowerCase() as Hex
}

/**
 * Revokes the live attestation `uid` of `schemaUid`. Only its attester can. `kind` and `noun`
 * name it in errors ("not a Staff half", "only the half's attester").
 */
export async function revokeRecord(params: { wallet?: PublishWallet; uid: string }, schemaUid: string, kind: string, noun: string): Promise<void> {
  const uid = uidParam(params.uid, 'uid')
  const record = await readLive(uid, `The ${kind}`)
  if (record.schema.toLowerCase() !== schemaUid) throw new Error(`${uid} is not a ${kind}.`)
  const wallet = resolvePublishWallet({ wallet: params.wallet })
  if (!sameAddress(wallet.txSender.address, record.attester)) {
    throw new Error(`This wallet sends as ${wallet.txSender.address}; only the ${noun}'s attester, ${record.attester}, can revoke it.`)
  }
  const { transactionHash } = await wallet.txSender.sendTransaction(prepareEasMultiRevoke([{ schema: schemaUid as Hex, data: [{ uid }] }]))
  await waitForPublishReceipt(transactionHash)
}

/**
 * Registers `definition` (zero resolver, revocable) and names it, if the chain lacks it. `caller`
 * is the function an error names.
 */
export async function ensureSchema(
  account: PublishWallet | SeedTxSender,
  definition: string,
  schemaUid: string,
  schemaName: string,
  caller = `registering ${schemaName}`,
): Promise<Hex> {
  const sender = senderOf(account, caller)
  if (!(await getSchemaRecord(schemaUid))) {
    const send = async (tx: Parameters<SeedTxSender['sendTransaction']>[0]) =>
      waitForPublishReceipt((await sender.sendTransaction(tx)).transactionHash)
    await send(registerSchema({ schema: definition, resolverAddress: ZERO_ADDRESS, revocable: true }))
    await send(prepareNameSchemaAttestation({ schemaUid, schemaName }))
  }
  return schemaUid as Hex
}
