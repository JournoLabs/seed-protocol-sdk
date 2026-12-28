import { afterAll, beforeAll, describe, expect, mock, setSystemTime, test } from 'bun:test'
import { BaseEasClient, CLAIM_ASK_SCHEMA_DEF, CLAIM_ASK_SCHEMA_UID, CLAIM_SCHEMA_DEF, CLAIM_SCHEMA_UID, claimKeyDigest, seedSchemaUid, decodeEasData } from '@seedprotocol/eas'
import { JsonRpcProvider, Wallet } from 'ethers'
import { createPublicClient, http, keccak256, parseAbi, parseEther, recoverMessageAddress, toHex, type Address } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { optimismSepolia } from 'viem/chains'
import { startAaStack, type AaStack } from '../../../test-utils/aaStack/aaStack'

// Ask and Claim attestations against the real OP Sepolia SchemaRegistry and EAS predeploys on the
// replayed fork, from EOAs. Keys, the clock and block timestamps are fixed so the fork reads only
// recorded state: an attestation's uid, and so the EAS storage slot it is written to, includes its
// block's time. The liveness rules are Query's (`getClaims`), not tested here.

const keyFor = (label: string) => keccak256(toHex(`seed claims ${label}`))

// An Ask's key is random and the Ask's uid includes it, so fixed keys keep the uids the same each run.
const realAccounts = await import('viem/accounts')
let askKeys = 0
mock.module('viem/accounts', () => ({ ...realAccounts, generatePrivateKey: () => keyFor(`ask ${++askKeys}`) }))

const { initPublish } = await import('../../config')
const { fromEthersWallet } = await import('../../helpers/seedSigner')
const { ClaimSchemaNotRegisteredError } = await import('../../errors')
const { getAttestedUidsFromReceipt, prepareEasAttest, ZERO_ADDRESS, ZERO_BYTES32 } = await import('../../helpers/easDirect')
const { registerSchema, getSchemaRecord } = await import('../../helpers/schemaRegistry')
const { waitForPublishReceipt } = await import('../../helpers/chainClient')
const claims = await import('./index')

const EAS = '0x4200000000000000000000000000000000000021' as Address
const SEED_SCHEMA_DEF = 'bytes32 claim_test_seed'
const SEED_SCHEMA_UID = seedSchemaUid(SEED_SCHEMA_DEF) as `0x${string}`

type Wallet_ = ReturnType<typeof fromEthersWallet>
let stack: AaStack & { forkMisses: string[] }
// No response caching: ethers reuses a nonce it read in the last 250 ms, and the next send comes sooner.
const eoaWallet = (label: string): Wallet_ =>
  fromEthersWallet(new Wallet(keyFor(label), new JsonRpcProvider(stack.rpcUrl, optimismSepolia.id, { staticNetwork: true, cacheTimeout: -1 })))

const ATTESTATION_ABI = parseAbi([
  'function getAttestation(bytes32 uid) view returns ((bytes32 uid, bytes32 schema, uint64 time, uint64 expirationTime, uint64 revocationTime, bytes32 refUID, address recipient, address attester, bool revocable, bytes data))',
])
const makeClient = (rpcUrl: string) => createPublicClient({ chain: optimismSepolia, transport: http(rpcUrl) })
let client: ReturnType<typeof makeClient>
const onChain = (uid: string) =>
  client.readContract({ address: EAS, abi: ATTESTATION_ABI, functionName: 'getAttestation', args: [uid as `0x${string}`] })
const nonce = (wallet: Wallet_) => client.getTransactionCount({ address: wallet.txSender.address as Address })
const fields = (definition: string, data: `0x${string}`) =>
  Object.fromEntries(decodeEasData(definition, data).map((f) => [f.name, String(f.value).toLowerCase()]))

async function seed(wallet: Wallet_): Promise<`0x${string}`> {
  const { transactionHash } = await wallet.txSender.sendTransaction(
    prepareEasAttest({
      schema: SEED_SCHEMA_UID,
      data: { recipient: ZERO_ADDRESS as `0x${string}`, expirationTime: 0n, revocable: true, refUID: ZERO_BYTES32 as `0x${string}`, data: ZERO_BYTES32 as `0x${string}`, value: 0n },
    }),
  )
  const receipt = await waitForPublishReceipt(transactionHash)
  const created = getAttestedUidsFromReceipt(receipt, EAS, wallet.txSender.address).find((a) => a.schemaUid.toLowerCase() === SEED_SCHEMA_UID)
  if (!created) throw new Error('no attestation')
  return created.uid.toLowerCase() as `0x${string}`
}

let owner: Wallet_
let contributor: Wallet_
let mallory: Wallet_
const uids = {} as Record<'standIn' | 'identity' | 'ownerIdentity' | 'standIn2', `0x${string}`>

beforeAll(async () => {
  setSystemTime(new Date('2026-12-05T00:00:00Z'))
  // The fork has no indexer: attestClaim's listing of earlier Claims on an Ask finds none.
  BaseEasClient.configure({ getEasClient: () => ({ request: async () => ({ halves: [] }) }) as never })
  stack = await startAaStack({ bundler: false })
  initPublish({ chain: optimismSepolia, rpcUrl: stack.rpcUrl, uploadApiBaseUrl: 'http://127.0.0.1:9' })
  client = makeClient(stack.rpcUrl)
  const rpc = (method: string, params: unknown[]) =>
    fetch(stack.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  await rpc('evm_setNextBlockTimestamp', [Date.parse('2030-02-01T00:00:00Z') / 1000])
  await rpc('anvil_setBlockTimestampInterval', [1])

  owner = eoaWallet('owner')
  contributor = eoaWallet('contributor')
  mallory = eoaWallet('mallory')
  for (const w of [owner, contributor, mallory]) await stack.setBalance(w.txSender.address as Address, parseEther('1'))

  if (!(await getSchemaRecord(SEED_SCHEMA_UID))) {
    await waitForPublishReceipt(
      (await owner.txSender.sendTransaction(registerSchema({ schema: SEED_SCHEMA_DEF, resolverAddress: ZERO_ADDRESS, revocable: true }))).transactionHash,
    )
  }
  uids.standIn = await seed(owner)
  uids.identity = await seed(contributor)
  uids.ownerIdentity = await seed(owner)
  uids.standIn2 = await seed(owner)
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

describe('claim Asks and Claims on OP Sepolia', () => {
  test('refuses while a schema is missing, then any wallet registers both once', async () => {
    const before = await nonce(owner)
    await expect(claims.attestClaimAsk({ wallet: owner, standInUid: uids.standIn })).rejects.toBeInstanceOf(ClaimSchemaNotRegisteredError)
    expect(await nonce(owner)).toBe(before)

    expect(await claims.ensureClaimSchemas(mallory)).toEqual({ askSchemaUid: CLAIM_ASK_SCHEMA_UID, claimSchemaUid: CLAIM_SCHEMA_UID })
    const registered = await nonce(mallory)
    await claims.ensureClaimSchemas(mallory)
    expect(await nonce(mallory)).toBe(registered)
  }, 60_000)

  test('the owner asks and the contributor claims with the link’s key', async () => {
    const { uid: askUid, askKey } = await claims.attestClaimAsk({ wallet: owner, standInUid: uids.standIn })
    const ask = await onChain(askUid)
    expect(ask.schema).toBe(CLAIM_ASK_SCHEMA_UID as `0x${string}`)
    expect(ask.attester).toBe(owner.txSender.address as Address)
    expect(ask.recipient).toBe(ZERO_ADDRESS as Address)
    expect(ask.refUID).toBe(uids.standIn)
    expect(ask.revocable).toBe(true)
    expect(fields(CLAIM_ASK_SCHEMA_DEF, ask.data)).toEqual({ key: privateKeyToAccount(askKey).address.toLowerCase() })

    const { uid } = await claims.attestClaim({ wallet: contributor, identityUid: uids.identity, askUid, askKey })
    const claim = await onChain(uid)
    expect(claim.schema).toBe(CLAIM_SCHEMA_UID as `0x${string}`)
    expect(claim.attester).toBe(contributor.txSender.address as Address)
    expect(claim.recipient).toBe(owner.txSender.address as Address)
    expect(claim.refUID).toBe(askUid)
    const data = fields(CLAIM_SCHEMA_DEF, claim.data)
    expect(data.identity).toBe(uids.identity)
    const signer = await recoverMessageAddress({
      message: { raw: claimKeyDigest({ askUid, identityUid: uids.identity, attester: contributor.txSender.address }) },
      signature: data.key_signature as `0x${string}`,
    })
    expect(signer).toBe(privateKeyToAccount(askKey).address)

    await expect(claims.revokeClaimAsk({ wallet: contributor, uid: askUid })).rejects.toThrow(/only the Ask's attester/)
    await claims.revokeClaim({ wallet: contributor, uid })
    expect((await onChain(uid)).revocationTime).toBeGreaterThan(0n)
    await expect(claims.revokeClaim({ wallet: contributor, uid })).rejects.toThrow(`The Claim ${uid} is revoked.`)
    await expect(claims.revokeClaim({ wallet: owner, uid: askUid })).rejects.toThrow(`${askUid} is not a Claim.`)
    await claims.revokeClaimAsk({ wallet: owner, uid: askUid })
    expect((await onChain(askUid)).revocationTime).toBeGreaterThan(0n)
  }, 60_000)

  test('the owner claims a stand-in for an identity of their own, with no Ask', async () => {
    const { uid } = await claims.attestClaim({ wallet: owner, identityUid: uids.ownerIdentity, standInUid: uids.standIn2 })
    const claim = await onChain(uid)
    expect(claim.refUID).toBe(uids.standIn2)
    expect(claim.recipient).toBe(owner.txSender.address as Address)
    expect(fields(CLAIM_SCHEMA_DEF, claim.data)).toEqual({ identity: uids.ownerIdentity, key_signature: '0x' })
  }, 60_000)

  test('refuses before sending', async () => {
    const { uid: askUid, askKey } = await claims.attestClaimAsk({ wallet: owner, standInUid: uids.standIn })
    const before = await nonce(contributor)
    const mallorysBefore = await nonce(mallory)
    await expect(claims.attestClaimAsk({ wallet: mallory, standInUid: uids.standIn })).rejects.toThrow(/stand-in seed's attester/)
    await expect(claims.attestClaim({ wallet: mallory, identityUid: uids.identity, askUid, askKey })).rejects.toThrow(/identity seed's attester/)
    await expect(
      claims.attestClaim({ wallet: contributor, identityUid: uids.identity, askUid, askKey: keyFor('not the link') }),
    ).rejects.toThrow(/not the key of Ask/)
    await expect(claims.attestClaim({ wallet: contributor, identityUid: uids.identity, askUid: uids.standIn, askKey })).rejects.toThrow(/not a claim Ask/)
    await expect(claims.attestClaim({ wallet: contributor, identityUid: uids.identity, standInUid: uids.standIn })).rejects.toThrow(
      /only the stand-in seed's attester/,
    )
    await claims.revokeClaimAsk({ wallet: owner, uid: askUid })
    await expect(claims.attestClaim({ wallet: contributor, identityUid: uids.identity, askUid, askKey })).rejects.toThrow(/is revoked/)
    expect(await nonce(contributor)).toBe(before)
    expect(await nonce(mallory)).toBe(mallorysBefore)
  }, 60_000)
})
