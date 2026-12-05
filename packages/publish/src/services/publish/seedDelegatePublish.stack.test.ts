import { afterAll, beforeAll, describe, expect, setSystemTime, test } from 'bun:test'
import { Wallet } from 'ethers'
import {
  createPublicClient,
  createWalletClient,
  decodeAbiParameters,
  encodeAbiParameters,
  encodePacked,
  http,
  keccak256,
  parseEther,
  parseEventLogs,
  stringToHex,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type Transport,
} from 'viem'
import { entryPoint08Abi } from 'viem/account-abstraction'
import { privateKeyToAccount } from 'viem/accounts'
import { optimismSepolia } from 'viem/chains'
import { startAaStack, type AaStack } from '../../../test-utils/aaStack/aaStack'
import { SEED_DELEGATE_ABI } from '../../../test-utils/aaStack/seedDelegate'
import { getPublishConfig, initPublish, type PublishConfig } from '../../config'
import { easAbi } from '../../helpers/abi/eas'
import { schemaRegistryAbi } from '../../helpers/abi/schemaRegistry'
import { createPermissionlessTxSender } from '../../helpers/adapters/permissionlessTxSender'
import { permissionlessSenderOptions } from '../../helpers/adapters/permissionlessSenderOptions'
import { SEED_DELEGATE_ADDRESSES, SIMPLE_7702_ACCOUNT_ADDRESS } from '../../helpers/constants'
import { type MultiPublishRequest } from '../../helpers/contracts'
import { publishUnits, partRequests } from '../../helpers/publishParts'
import { publishNonceKey } from '../../helpers/pinnedNonce'
import { fromEthersWallet, type PublishWallet } from '../../helpers/seedSigner'
import { resolveMultiPublishSender } from './actors/createAttestations'
import { attributeMultiPublishReceipt } from './actors/multiPublishReceipt'

// An EOA's publish through the Seed delegate (ADR 0040) on a replayed OP Sepolia fork: the real
// EntryPoint v0.8, Simple7702Account, EAS and schema registry, with SeedPublisher7702 at its
// OP Sepolia address. Config sets no seedDelegateAddress, so the chain default is what's tested.
// Keys, the clock and block timestamps are fixed so the fork reads only recorded state: viem takes
// each UserOp's nonce key from Date.now(), and an attestation's uid, so the EAS storage slot it is
// written to, includes its block's time.

const EAS = '0x4200000000000000000000000000000000000021' as Address
const SCHEMA_REGISTRY = '0x4200000000000000000000000000000000000020' as Address
const ZERO = `0x${'0'.repeat(64)}` as Hex
const keyFor = (label: string) => keccak256(toHex(`seed delegate publish stack ${label}`))

const SCHEMAS = {
  authorSeed: 'bytes32 seedDelegateStackAuthor',
  postSeed: 'bytes32 seedDelegateStackPost',
  version: 'uint8 seedDelegateStackVersion',
  name: 'string seedDelegateStackName',
  authors: 'bytes32[] seedDelegateStackAuthors',
} as const
const uidOfSchema = (schema: string) => keccak256(encodePacked(['string', 'address', 'bool'], [schema, zeroAddress, true]))
const SCHEMA = Object.fromEntries(Object.entries(SCHEMAS).map(([k, s]) => [k, uidOfSchema(s)])) as Record<
  keyof typeof SCHEMAS,
  Hex
>

const entry = (data: Hex) => ({ recipient: zeroAddress, expirationTime: 0n, revocable: true, refUID: ZERO, data, value: 0n })
const listOf = (words: Hex[]) => encodeAbiParameters([{ type: 'bytes32[]' }], [words])
const wordOf = (localId: string) => stringToHex(localId, { size: 32 })

const authorRequest = (localId: string, postLocalId: string, elementIndex: number): MultiPublishRequest => ({
  localId,
  seedUid: ZERO,
  seedSchemaUid: SCHEMA.authorSeed,
  versionUid: ZERO,
  versionSchemaUid: SCHEMA.version,
  seedIsRevocable: true,
  listOfAttestations: [
    { schema: SCHEMA.name, _easType: 'string', data: [entry(encodeAbiParameters([{ type: 'string' }], [`Author ${localId}`]))] },
  ],
  propertiesToUpdate: [{ publishLocalId: postLocalId, propertySchemaUid: SCHEMA.authors, listElement: true, elementIndex }],
})

/** A Post whose `authors` list holds each entry of `authors`: a draft's local id, or a published seed uid. */
const postRequest = (localId: string, authors: Hex[]): MultiPublishRequest => ({
  localId,
  seedUid: ZERO,
  seedSchemaUid: SCHEMA.postSeed,
  versionUid: ZERO,
  versionSchemaUid: SCHEMA.version,
  seedIsRevocable: true,
  listOfAttestations: [{ schema: SCHEMA.authors, _easType: 'bytes32[]', data: [entry(listOf(authors))] }],
  propertiesToUpdate: [],
})

/** Draft authors and the Post that lists them, each author referencing the Post back. */
const draftGraph = (prefix: string, authorCount: number): MultiPublishRequest[] => {
  const post = `${prefix}post`
  const authors = Array.from({ length: authorCount }, (_, i) => `${prefix}author${i}`)
  return [...authors.map((a, i) => authorRequest(a, post, i)), postRequest(post, authors.map(wordOf))]
}

let stack: AaStack & { forkMisses: string[] }
let client: PublicClient<Transport, typeof optimismSepolia>
let baseConfig: PublishConfig

beforeAll(async () => {
  setSystemTime(new Date('2026-11-06T00:00:00Z'))
  stack = await startAaStack()
  baseConfig = {
    chain: optimismSepolia,
    rpcUrl: stack.rpcUrl,
    bundlerUrl: stack.bundlerUrl,
    paymasterUrl: stack.paymasterUrl,
    uploadApiBaseUrl: 'http://127.0.0.1:9',
    payment: { whenSponsorDeclines: 'user' },
  }
  initPublish(baseConfig)
  client = createPublicClient({ chain: optimismSepolia, transport: http(stack.rpcUrl) })
  const rpc = (method: string, params: unknown[]) => client.request({ method: method as never, params: params as never })
  // Later than any block the stack mined at wall-clock time, then one second per block.
  await rpc('evm_setNextBlockTimestamp', [Date.parse('2030-01-01T00:00:00Z') / 1000])
  await rpc('anvil_setBlockTimestampInterval', [1])

  // Register this file's schemas on the fork, so it doesn't depend on which ones OP Sepolia has.
  const registrar = privateKeyToAccount(keyFor('registrar'))
  await stack.setBalance(registrar.address, parseEther('1'))
  const registrarClient = createWalletClient({ account: registrar, chain: optimismSepolia, transport: http(stack.rpcUrl) })
  for (const schema of Object.values(SCHEMAS)) {
    const hash = await registrarClient.writeContract({
      address: SCHEMA_REGISTRY,
      abi: schemaRegistryAbi,
      functionName: 'register',
      args: [schema, zeroAddress, true],
    })
    await client.waitForTransactionReceipt({ hash })
  }
}, 120_000)

afterAll(async () => {
  setSystemTime()
  await stack?.stop()
  if (stack?.forkMisses.length) {
    throw new Error(
      `The fork read state the fixture lacks; record it again (SEED_AA_STACK_RECORD=1 SEED_LIVE_NETWORK_TESTS=1):\n${stack.forkMisses.join('\n')}`,
    )
  }
})

/** The EOA's wallet as `ensureWalletThenPublish` builds it from config: the chain's Seed delegate. */
async function delegateWallet(label: string): Promise<PublishWallet> {
  const signer = fromEthersWallet(new Wallet(keyFor(label))).signer
  const txSender = await createPermissionlessTxSender(permissionlessSenderOptions(getPublishConfig(), signer))
  return { signer, txSender, kind: 'eoa' }
}

const designator = (target: string): Hex => `0xef0100${target.slice(2).toLowerCase()}`
const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Sends `requests` as one multiPublish from the EOA, as a publish part does, and checks the receipt as publish does. */
async function sendPart(wallet: PublishWallet, requests: MultiPublishRequest[], nonceKey?: bigint) {
  const address = wallet.txSender.address as Address
  const { sendMultiPublish, attesterAddress, checkReceipt } = await resolveMultiPublishSender({ address, wallet })
  expect(sameAddress(attesterAddress, address)).toBe(true)
  // Only the delegate route checks for a call that attested nothing.
  expect(checkReceipt).toBeDefined()
  const { transactionHash } = await sendMultiPublish(requests, (send) => send(nonceKey))
  const receipt = (await client.waitForTransactionReceipt({ hash: transactionHash })) as TransactionReceipt
  expect(receipt.status).toBe('success')
  checkReceipt!(receipt, requests)
  const attested = parseEventLogs({ abi: easAbi, eventName: 'Attested', logs: receipt.logs })
  const [userOp] = parseEventLogs({ abi: entryPoint08Abi, eventName: 'UserOperationEvent', logs: receipt.logs })
  return { receipt, attested, userOp: userOp!.args }
}

describe('an EOA publishing through the Seed delegate', () => {
  test('the chain default is the deployed delegate, on the fork EAS', async () => {
    expect(getPublishConfig().seedDelegateAddress).toBe(SEED_DELEGATE_ADDRESSES[optimismSepolia.id])
    expect(stack.seedDelegate).toBe(SEED_DELEGATE_ADDRESSES[optimismSepolia.id]!)
    const eas = await client.readContract({ address: stack.seedDelegate, abi: SEED_DELEGATE_ABI, functionName: 'getEas' })
    expect(eas).toBe(EAS)
  })

  test('first publish delegates and publishes in one sponsored UserOp', async () => {
    const wallet = await delegateWallet('first publish')
    const eoa = wallet.txSender.address as Address
    expect(await client.getCode({ address: eoa })).toBeUndefined()
    expect(await client.getBalance({ address: eoa })).toBe(0n)
    const sentBefore = stack.sentUserOps.length

    // A Post and its author, each referencing the other.
    const requests = draftGraph('a', 1)
    const { receipt, attested, userOp } = await sendPart(wallet, requests)

    const sent = stack.sentUserOps.slice(sentBefore)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.eip7702Auth).toBeTruthy()
    expect(sameAddress(userOp.paymaster, stack.paymaster)).toBe(true)
    expect(await client.getCode({ address: eoa })).toBe(designator(stack.seedDelegate))
    expect(await client.getBalance({ address: eoa })).toBe(0n)

    // Author seed and version, Post seed and version, the author's name and the Post's authors list.
    expect(attested).toHaveLength(6)
    for (const log of attested) expect(sameAddress(log.args.attester, eoa)).toBe(true)

    // What publish records from the receipt is what EAS holds.
    const [author, post] = attributeMultiPublishReceipt({ receipt, requests, easContractAddress: EAS, attester: eoa })
    const uidsBySchema = (schema: Hex) => attested.filter((l) => l.args.schemaUID === schema).map((l) => l.args.uid)
    expect([author!.seedUid]).toEqual(uidsBySchema(SCHEMA.authorSeed))
    expect([post!.seedUid]).toEqual(uidsBySchema(SCHEMA.postSeed))
    expect([author!.versionUid, post!.versionUid].sort()).toEqual(uidsBySchema(SCHEMA.version).sort())
    expect(author!.propertyPairs.map((p) => p.attestationUid)).toEqual(uidsBySchema(SCHEMA.name))
    const [authorsPair] = post!.propertyPairs
    expect(authorsPair!.attestationUid).toEqual(uidsBySchema(SCHEMA.authors)[0]!)

    // The Post's list holds the author's new seed uid, not the draft placeholder.
    const list = await client.readContract({ address: EAS, abi: easAbi, functionName: 'getAttestation', args: [authorsPair!.attestationUid as Hex] })
    expect(sameAddress(list.attester, eoa)).toBe(true)
    expect(list.refUID).toBe(post!.versionUid as Hex)
    const [listed] = decodeAbiParameters([{ type: 'bytes32[]' }], list.data)
    expect(listed).toEqual([author!.seedUid as Hex])
  }, 120_000)

  test('split parts self-pay after the sponsor declines mid-run', async () => {
    const wallet = await delegateWallet('split')
    const eoa = wallet.txSender.address as Address
    await stack.setBalance(eoa, parseEther('1'))
    const units = publishUnits(draftGraph('b', 2))
    expect(units.map((u) => u.map((r) => r.localId))).toEqual([['bauthor0'], ['bauthor1'], ['bpost']])

    // Part 1, sponsored: the two authors, which also delegates the EOA.
    const part1 = await sendPart(wallet, partRequests(units, 2), publishNonceKey('split run', 1))
    expect(sameAddress(part1.userOp.paymaster, stack.paymaster)).toBe(true)
    expect(part1.userOp.nonce).toBe(publishNonceKey('split run', 1) << 64n)
    expect(await client.getCode({ address: eoa })).toBe(designator(stack.seedDelegate))
    const authorUids = part1.attested.filter((l) => l.args.schemaUID === SCHEMA.authorSeed).map((l) => l.args.uid)
    expect(authorUids).toHaveLength(2)

    // Part 2 after the sponsor stops: the Post, listing the authors part 1 published.
    stack.setPaymasterMode('decline')
    try {
      const balanceBefore = await client.getBalance({ address: eoa })
      const part2 = await sendPart(wallet, [postRequest('bpost', authorUids)], publishNonceKey('split run', 2))
      expect(part2.userOp.paymaster).toBe(zeroAddress)
      expect(part2.userOp.nonce).toBe(publishNonceKey('split run', 2) << 64n)
      expect(await client.getBalance({ address: eoa })).toBeLessThan(balanceBefore)

      for (const log of [...part1.attested, ...part2.attested]) expect(sameAddress(log.args.attester, eoa)).toBe(true)
      const listUid = part2.attested.find((l) => l.args.schemaUID === SCHEMA.authors)!.args.uid
      const list = await client.readContract({ address: EAS, abi: easAbi, functionName: 'getAttestation', args: [listUid] })
      expect(decodeAbiParameters([{ type: 'bytes32[]' }], list.data)[0]).toEqual(authorUids)
    } finally {
      stack.setPaymasterMode('sponsor')
    }
  }, 120_000)

  test('moves an EOA from Simple7702Account', async () => {
    const signer = fromEthersWallet(new Wallet(keyFor('moves'))).signer
    // An EOA that delegated before the Seed delegate existed: permissionless's default.
    const before = await createPermissionlessTxSender({ signer, bundlerUrl: stack.bundlerUrl, paymasterUrl: stack.paymasterUrl })
    await before.sendTransaction({ to: '0x000000000000000000000000000000000000bEEF', data: '0x' })
    expect(await client.getCode({ address: signer.address as Address })).toBe(designator(SIMPLE_7702_ACCOUNT_ADDRESS))

    const wallet = await delegateWallet('moves')
    const sentBefore = stack.sentUserOps.length
    const { attested } = await sendPart(wallet, draftGraph('c', 1))

    expect(stack.sentUserOps.slice(sentBefore).map((op) => !!op.eip7702Auth)).toEqual([true])
    expect(await client.getCode({ address: signer.address as Address })).toBe(designator(stack.seedDelegate))
    expect(attested).toHaveLength(6)
    for (const log of attested) expect(sameAddress(log.args.attester, signer.address)).toBe(true)
  }, 120_000)
})
