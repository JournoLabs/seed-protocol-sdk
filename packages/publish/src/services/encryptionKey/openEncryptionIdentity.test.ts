import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import {
  buildKeystoreManifest,
  createEncryptionIdentity,
  eoaSignatureMessage,
  eoaSignatureStanza,
  generateEoaSignatureSalt,
  generatePasskeySalt,
  generateRecoveryPhrase,
  passkeyStanza,
  recoveryKeyFromPhrase,
  recoveryStanza,
  signKeyBinding,
  type EncryptionIdentity,
  type KeystoreUnlock,
  type PasskeyPrfEvaluator,
  type Stanza,
} from '@seedprotocol/encryption'
import { BaseEasClient, ENCRYPTION_KEY_SCHEMA_DEF, ENCRYPTION_KEY_SCHEMA_UID, ZERO_BYTES32, bytes32ToArweaveTxId, decodeEasData } from '@seedprotocol/eas'
import { BaseArweaveClient } from '@seedprotocol/sdk'
import { bytesToHex, decodeFunctionData, encodeFunctionResult, keccak256, toHex, zeroAddress } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { optimismSepolia } from 'viem/chains'
import { setConfigRef } from '../../config'
import { easAbi } from '../../helpers/abi/eas'
import { encodeEncryptionKeyData, getVerifiedEncryptionKey } from './index'
import { openEncryptionIdentity } from './openEncryptionIdentity'

// Real manifests and registrations. The gateways and the RPC node are answered by `fetch` below, and
// the indexer by the EAS client, from what each test put in `manifests`, `chain` and `indexer`.

const RPC = 'http://rpc.test'
const GATEWAY = 'http://gateway.test'
const wallet = privateKeyToAccount(keccak256(toHex('open identity wallet')))
const ACCOUNT = wallet.address

type OnChain = { data: `0x${string}`; revocationTime: number; attester: string }
const chain = new Map<string, OnChain>()
let indexer: unknown[] = []
/** What the gateway holds, by transaction id. */
const manifests = new Map<string, () => Response>()
let gatewayReads: string[] = []
let rpcDown = false

const realFetch = globalThis.fetch
beforeAll(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.startsWith(RPC)) {
      if (rpcDown) throw new TypeError('fetch failed')
      const { id, params } = JSON.parse(String(init?.body))
      const { args } = decodeFunctionData({ abi: easAbi, data: params[0].data })
      const uid = (args as [`0x${string}`])[0]
      const row = chain.get(uid)
      const result = encodeFunctionResult({
        abi: easAbi,
        functionName: 'getAttestation',
        result: {
          uid: row ? uid : ZERO_BYTES32,
          schema: row ? ENCRYPTION_KEY_SCHEMA_UID : ZERO_BYTES32,
          time: 1n,
          expirationTime: 0n,
          revocationTime: BigInt(row?.revocationTime ?? 0),
          refUID: ZERO_BYTES32,
          recipient: zeroAddress,
          attester: row?.attester ?? zeroAddress,
          revocable: true,
          data: row?.data ?? '0x',
        } as never,
      })
      return Response.json({ jsonrpc: '2.0', id, result })
    }
    if (url.startsWith(`${GATEWAY}/raw/`)) {
      const id = url.split('/raw/')[1]!
      gatewayReads.push(id)
      return manifests.get(id)?.() ?? new Response('', { status: 404 })
    }
    return new Response('', { status: 404 })
  }) as typeof fetch
  BaseArweaveClient.setHost(GATEWAY)
  BaseEasClient.configure({
    getEasClient: () => ({
      request: async (_doc: unknown, { where }: { where: { AND?: unknown } }) => ({
        itemProperties: where.AND ? indexer.filter((row) => !(row as { revocationTime: number }).revocationTime) : indexer,
      }),
    }) as never,
  })
  setConfigRef({ chain: optimismSepolia, rpcUrl: RPC, uploadApiBaseUrl: 'http://upload.test' })
})
afterAll(() => {
  globalThis.fetch = realFetch
  setConfigRef(null)
})
beforeEach(() => {
  chain.clear()
  manifests.clear()
  indexer = []
  gatewayReads = []
  rpcDown = false
})

let counter = 0
type RegisterOptions = { revoked?: boolean; indexerSaysLive?: boolean; served?: (() => Response) | null; keystoreTx?: string }

/** Registers `identity` for ACCOUNT with a manifest of `stanzas`, newer than every earlier one. */
async function register(identity: EncryptionIdentity, stanzas: Stanza[], options: RegisterOptions = {}) {
  const n = ++counter
  const uid = keccak256(toHex(`registration ${n}`))
  const manifest = await buildKeystoreManifest(identity, stanzas)
  const keystoreTx = options.keystoreTx ?? bytes32ToArweaveTxId(keccak256(toHex(`manifest ${n}`)))
  const data = encodeEncryptionKeyData({
    keyId: identity.keyId,
    recipientKey: identity.recipient.publicKey,
    tagKey: identity.tagKey.publicKey,
    bindingKey: identity.bindingKey.publicKey,
    bindingSignature: signKeyBinding(identity, { account: ACCOUNT, chainId: optimismSepolia.id }),
    keystoreTx,
  })
  const revocationTime = options.revoked ? 2 : 0
  chain.set(uid, { data, revocationTime, attester: ACCOUNT })
  const fields = decodeEasData(ENCRYPTION_KEY_SCHEMA_DEF, data)
  indexer.push({
    id: uid,
    attester: ACCOUNT,
    timeCreated: n,
    revocationTime: options.indexerSaysLive ? 0 : revocationTime,
    decodedDataJson: JSON.stringify(fields.map(({ name, value }) => ({ name, value: { name, value } }))),
  })
  if (options.served !== null) manifests.set(keystoreTx, options.served ?? (() => new Response(manifest as BodyInit)))
  return { uid, keystoreTx, manifest }
}

/** A passkey whose PRF is a hash of its own secret and the salt, and how often it was asked. */
function fakePasskey() {
  const credentialId = crypto.getRandomValues(new Uint8Array(20))
  const secret = toHex(crypto.getRandomValues(new Uint8Array(32)))
  const prf = (salt: Uint8Array) => keccak256(`${secret}${bytesToHex(salt).slice(2)}`, 'bytes')
  const passkey = {
    prompts: 0,
    outputs: [] as Uint8Array[],
    evaluator: (async (requests) => {
      passkey.prompts++
      const own = requests.find((r) => bytesToHex(r.credentialId) === bytesToHex(credentialId))
      if (!own) return null
      passkey.outputs.push(prf(own.salt))
      return { credentialId, prfOutput: prf(own.salt) }
    }) as PasskeyPrfEvaluator,
    stanza: (identity: EncryptionIdentity) => {
      const salt = generatePasskeySalt()
      return passkeyStanza(identity, { credentialId, salt, prfOutput: prf(salt) })
    },
  }
  return passkey
}
const phraseStanza = async (identity: EncryptionIdentity, phrase: string) =>
  recoveryStanza(identity, (await recoveryKeyFromPhrase(phrase)).publicKey)
async function walletStanza(identity: EncryptionIdentity) {
  const salt = generateEoaSignatureSalt()
  const signature = await wallet.signMessage({ message: eoaSignatureMessage(salt) })
  return eoaSignatureStanza(identity, { salt, signature, acceptWalletKeyRisk: true })
}
const signMessage = (message: string) => wallet.signMessage({ message })
const failure = (promise: Promise<unknown>) => promise.then(() => { throw new Error('expected a rejection') }, (err: unknown) => err as Error & Record<string, unknown>)

describe('openEncryptionIdentity', () => {
  test('opens the current identity with a recovery phrase, a passkey or a wallet signature', async () => {
    const identity = await createEncryptionIdentity()
    const phrase = generateRecoveryPhrase()
    const passkey = fakePasskey()
    await register(identity, [await phraseStanza(identity, phrase), await passkey.stanza(identity), await walletStanza(identity)])
    const unlocks: KeystoreUnlock[] = [{ recoveryPhrase: phrase }, { passkey: passkey.evaluator }, { signMessage }]
    for (const unlock of unlocks) {
      const opened = await openEncryptionIdentity({ account: ACCOUNT, unlock })
      expect(opened.keyId).toBe(identity.keyId)
      expect(opened.secret).toEqual(identity.secret)
    }
  })

  test('finds the key of an account given without 0x, in another case or with spaces around it', async () => {
    const identity = await createEncryptionIdentity()
    const phrase = generateRecoveryPhrase()
    const { uid } = await register(identity, [await phraseStanza(identity, phrase)])
    const unlock = { recoveryPhrase: phrase }
    for (const account of [ACCOUNT.slice(2), ACCOUNT.toLowerCase(), ` ${ACCOUNT} `]) {
      expect((await getVerifiedEncryptionKey({ account }))?.uid).toBe(uid)
      expect((await openEncryptionIdentity({ account, unlock })).keyId).toBe(identity.keyId)
      expect((await openEncryptionIdentity({ account, unlock, includeRevoked: true })).current?.keyId).toBe(identity.keyId)
    }
    expect(await getVerifiedEncryptionKey({ account: 'not an address' })).toBeUndefined()
  })

  test('NO_REGISTRATION when none passes the checks, without a gateway read or a prompt', async () => {
    const passkey = fakePasskey()
    const unlock = { passkey: passkey.evaluator }
    expect(await failure(openEncryptionIdentity({ account: ACCOUNT, unlock }))).toMatchObject({ name: 'EncryptionIdentityError', code: 'NO_REGISTRATION' })

    const identity = await createEncryptionIdentity()
    await register(identity, [await passkey.stanza(identity)], { revoked: true, indexerSaysLive: true })
    expect(await failure(openEncryptionIdentity({ account: ACCOUNT, unlock }))).toMatchObject({ code: 'NO_REGISTRATION' })
    expect(gatewayReads).toEqual([])
    expect(passkey.prompts).toBe(0)
  })

  test('NO_KEYSTORE when the registration names no manifest', async () => {
    const identity = await createEncryptionIdentity()
    const phrase = generateRecoveryPhrase()
    const { uid } = await register(identity, [await phraseStanza(identity, phrase)], { keystoreTx: bytes32ToArweaveTxId(ZERO_BYTES32) })
    expect(await failure(openEncryptionIdentity({ account: ACCOUNT, unlock: { recoveryPhrase: phrase } }))).toMatchObject({
      code: 'NO_KEYSTORE',
      registrationUid: uid,
      keyId: identity.keyId,
    })
    expect(gatewayReads).toEqual([])
  })

  test('KEYSTORE_UNAVAILABLE when no gateway has the manifest yet, naming hosts and answers', async () => {
    const identity = await createEncryptionIdentity()
    const passkey = fakePasskey()
    const { keystoreTx } = await register(identity, [await passkey.stanza(identity)], { served: null })
    const err = await failure(openEncryptionIdentity({ account: ACCOUNT, unlock: { passkey: passkey.evaluator } }))
    expect(err).toMatchObject({ code: 'KEYSTORE_UNAVAILABLE', keystoreTx, keyId: identity.keyId })
    expect(err.message).toContain('gateway.test: 404')
    expect(err.message).not.toContain('http://')
    expect(passkey.prompts).toBe(0)
  })

  test("never prompts for a page, an oversized body or another key's manifest", async () => {
    const other = await createEncryptionIdentity()
    const passkey = fakePasskey()
    const othersManifest = await buildKeystoreManifest(other, [await passkey.stanza(other)])
    const oversized = async (identity: EncryptionIdentity) =>
      new Uint8Array([...(await buildKeystoreManifest(identity, [await passkey.stanza(identity)])), ...new Uint8Array(70_000)])
    const answers: ((identity: EncryptionIdentity) => Promise<BodyInit>)[] = [
      async () => '<html>pending</html>',
      async () => othersManifest as BodyInit,
      async (identity) => (await oversized(identity)) as BodyInit,
    ]
    for (const answer of answers) {
      const identity = await createEncryptionIdentity()
      const body = await answer(identity)
      const { keystoreTx } = await register(identity, [await passkey.stanza(identity)], { served: () => new Response(body) })
      // Every gateway answers the same, so nothing says a retry would help.
      const wasFetch = globalThis.fetch
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).includes('/raw/') ? new Response(body) : wasFetch(input, init)) as typeof fetch
      try {
        expect(await failure(openEncryptionIdentity({ account: ACCOUNT, unlock: { passkey: passkey.evaluator } }))).toMatchObject({
          code: 'KEYSTORE_MISMATCH',
          keystoreTx,
        })
      } finally {
        globalThis.fetch = wasFetch
      }
    }
    expect(passkey.prompts).toBe(0)
  })

  test("throws the keystore's own error for an unlock that doesn't match, and an altered manifest", async () => {
    const identity = await createEncryptionIdentity()
    const phrase = generateRecoveryPhrase()
    const { manifest, keystoreTx } = await register(identity, [await phraseStanza(identity, phrase)])
    const open = (unlock: KeystoreUnlock) => failure(openEncryptionIdentity({ account: ACCOUNT, unlock }))
    expect(await open({ recoveryPhrase: generateRecoveryPhrase() })).toMatchObject({ name: 'EnvelopeError', code: 'NO_KEY' })
    expect(await open({ passkey: fakePasskey().evaluator })).toMatchObject({ code: 'NO_KEY' })
    expect(await open({ signMessage })).toMatchObject({ code: 'NO_KEY' })

    const altered = new Uint8Array(manifest)
    altered[altered.length - 1]! ^= 1
    manifests.set(keystoreTx, () => new Response(altered as BodyInit))
    expect(await open({ recoveryPhrase: phrase })).toMatchObject({ code: 'BAD_CHUNK' })
  })

  test('refuses a malformed recovery phrase before any request', async () => {
    const identity = await createEncryptionIdentity()
    await register(identity, [await phraseStanza(identity, generateRecoveryPhrase())])
    rpcDown = true
    expect(await failure(openEncryptionIdentity({ account: ACCOUNT, unlock: { recoveryPhrase: 'not a phrase' } }))).toMatchObject({ code: 'BAD_RECOVERY_PHRASE' })
  })

  test("passes on a rejected prompt's error and a failed chain read", async () => {
    const identity = await createEncryptionIdentity()
    await register(identity, [await walletStanza(identity)])
    const rejected = Object.assign(new Error('User rejected the request.'), { code: 4001 })
    expect(await failure(openEncryptionIdentity({ account: ACCOUNT, unlock: { signMessage: async () => { throw rejected } } }))).toBe(rejected as never)
    rpcDown = true
    expect(await failure(openEncryptionIdentity({ account: ACCOUNT, unlock: { signMessage } }))).not.toHaveProperty('code', 'NO_REGISTRATION')
  }, 20_000)
})

// Batch 20 item 9
test('reads registrations in a script that ran only initPublish', async () => {
  const slot = BaseEasClient as unknown as { _impl: unknown }
  const configured = slot._impl
  const wasFetch = globalThis.fetch
  slot._impl = null
  // The default client's indexer request, answered over HTTP.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(init?.body).includes('itemProperties') ? Response.json({ data: { itemProperties: indexer } }) : wasFetch(input, init)) as typeof fetch
  try {
    const identity = await createEncryptionIdentity()
    const phrase = generateRecoveryPhrase()
    const { uid } = await register(identity, [await phraseStanza(identity, phrase)])
    expect((await getVerifiedEncryptionKey({ account: ACCOUNT }))?.uid).toBe(uid)
    slot._impl = null
    expect((await openEncryptionIdentity({ account: ACCOUNT, unlock: { recoveryPhrase: phrase } })).keyId).toBe(identity.keyId)
  } finally {
    slot._impl = configured
    globalThis.fetch = wasFetch
  }
})

describe('openEncryptionIdentity with includeRevoked', () => {
  test('opens the current key first, then revoked ones newest first, with one prompt each', async () => {
    const passkey = fakePasskey()
    const [oldest, middle, newest] = [await createEncryptionIdentity(), await createEncryptionIdentity(), await createEncryptionIdentity()]
    await register(oldest, [await passkey.stanza(oldest)], { revoked: true })
    await register(middle, [await passkey.stanza(middle)], { revoked: true, indexerSaysLive: true })
    await register(newest, [await passkey.stanza(newest)])

    const opened = await openEncryptionIdentity({ account: ACCOUNT, unlock: { passkey: passkey.evaluator }, includeRevoked: true })
    expect(opened.current?.keyId).toBe(newest.keyId)
    expect(opened.revoked.map((i) => i.keyId)).toEqual([middle.keyId, oldest.keyId])
    expect(opened.unopened).toEqual([])
    expect(passkey.prompts).toBe(3)
  })

  test("skips registrations the chain doesn't confirm", async () => {
    const phrase = generateRecoveryPhrase()
    const [current, forged, copied] = [await createEncryptionIdentity(), await createEncryptionIdentity(), await createEncryptionIdentity()]
    const missing = await register(forged, [await phraseStanza(forged, phrase)], { revoked: true })
    chain.delete(missing.uid)
    const others = await register(copied, [await phraseStanza(copied, phrase)], { revoked: true })
    chain.get(others.uid)!.attester = zeroAddress
    await register(current, [await phraseStanza(current, phrase)])
    const opened = await openEncryptionIdentity({ account: ACCOUNT, unlock: { recoveryPhrase: phrase }, includeRevoked: true })
    expect(opened.current?.keyId).toBe(current.keyId)
    expect(opened.revoked).toEqual([])
    expect(opened.unopened).toEqual([])
  })

  test('opens an identity registered twice once, from its earlier manifest when the newer is unavailable', async () => {
    const passkey = fakePasskey()
    const identity = await createEncryptionIdentity()
    await register(identity, [await passkey.stanza(identity)], { revoked: true })
    const revised = await register(identity, [await passkey.stanza(identity)])
    const open = () => openEncryptionIdentity({ account: ACCOUNT, unlock: { passkey: passkey.evaluator }, includeRevoked: true })

    expect(await open()).toMatchObject({ current: { keyId: identity.keyId }, revoked: [], unopened: [] })
    expect(passkey.prompts).toBe(1)
    manifests.delete(revised.keystoreTx)
    expect(await open()).toMatchObject({ current: { keyId: identity.keyId }, revoked: [], unopened: [] })
    expect(passkey.prompts).toBe(2)
  })

  test("doesn't prompt again for a key whose newer manifest the passkey didn't open", async () => {
    const [enrolled, other] = [fakePasskey(), fakePasskey()]
    const identity = await createEncryptionIdentity()
    await register(identity, [await enrolled.stanza(identity)], { revoked: true })
    await register(identity, [await enrolled.stanza(identity)])
    expect(await failure(openEncryptionIdentity({ account: ACCOUNT, unlock: { passkey: other.evaluator }, includeRevoked: true }))).toMatchObject({ code: 'NO_KEY' })
    expect(other.prompts).toBe(1)
  })

  test('returns what opened and lists the rest, the current key included', async () => {
    const [oldPhrase, newPhrase] = [generateRecoveryPhrase(), generateRecoveryPhrase()]
    const [old, lost, current] = [await createEncryptionIdentity(), await createEncryptionIdentity(), await createEncryptionIdentity()]
    await register(old, [await phraseStanza(old, oldPhrase)], { revoked: true })
    const unavailable = await register(lost, [await phraseStanza(lost, oldPhrase)], { revoked: true, served: null })
    const live = await register(current, [await phraseStanza(current, newPhrase)])

    const opened = await openEncryptionIdentity({ account: ACCOUNT, unlock: { recoveryPhrase: oldPhrase }, includeRevoked: true })
    expect(opened.current).toBeUndefined()
    expect(opened.revoked.map((i) => i.keyId)).toEqual([old.keyId])
    expect(opened.unopened).toMatchObject([
      { registration: { uid: live.uid }, error: { code: 'NO_KEY' } },
      { registration: { uid: unavailable.uid }, error: { code: 'KEYSTORE_UNAVAILABLE' } },
    ])
  })

  test('opens revoked keys when none is live on chain, whatever the indexer says', async () => {
    const phrase = generateRecoveryPhrase()
    const identity = await createEncryptionIdentity()
    await register(identity, [await phraseStanza(identity, phrase)], { revoked: true, indexerSaysLive: true })
    const opened = await openEncryptionIdentity({ account: ACCOUNT, unlock: { recoveryPhrase: phrase }, includeRevoked: true })
    expect(opened.current).toBeUndefined()
    expect(opened.revoked.map((i) => i.keyId)).toEqual([identity.keyId])
  })

  test('stops prompting once a prompt is rejected, keeping what opened', async () => {
    const [a, b, c] = [await createEncryptionIdentity(), await createEncryptionIdentity(), await createEncryptionIdentity()]
    await register(a, [await walletStanza(a)], { revoked: true })
    await register(b, [await walletStanza(b)], { revoked: true })
    await register(c, [await walletStanza(c)])
    const rejected = new Error('User rejected the request.')
    let prompts = 0
    const unlock = { signMessage: async (message: string) => { if (++prompts === 2) throw rejected; return signMessage(message) } }
    const opened = await openEncryptionIdentity({ account: ACCOUNT, unlock, includeRevoked: true })
    expect(opened.current?.keyId).toBe(c.keyId)
    expect(opened.revoked).toEqual([])
    expect(opened.unopened.map((u) => [u.registration.keyId, u.error])).toEqual([[b.keyId, rejected], [a.keyId, rejected]])
    expect(prompts).toBe(2)
  })

  test("throws the current key's error when none opens, and NO_REGISTRATION when there is none", async () => {
    const unlock = { recoveryPhrase: generateRecoveryPhrase() }
    expect(await failure(openEncryptionIdentity({ account: ACCOUNT, unlock, includeRevoked: true }))).toMatchObject({ code: 'NO_REGISTRATION' })
    const [old, current] = [await createEncryptionIdentity(), await createEncryptionIdentity()]
    await register(old, [await phraseStanza(old, generateRecoveryPhrase())], { revoked: true })
    const live = await register(current, [await phraseStanza(current, generateRecoveryPhrase())], { served: null })
    expect(await failure(openEncryptionIdentity({ account: ACCOUNT, unlock, includeRevoked: true }))).toMatchObject({
      code: 'KEYSTORE_UNAVAILABLE',
      registrationUid: live.uid,
    })
  })
})

test('no error or log holds the phrase, PRF output, signature or identity secret', async () => {
  const levels = ['log', 'info', 'warn', 'error', 'debug'] as const
  const spies = levels.map((level) => spyOn(console, level).mockImplementation(() => {}))
  const identity = await createEncryptionIdentity()
  const phrase = generateRecoveryPhrase()
  const passkey = fakePasskey()
  const signatures: string[] = []
  const recordedSign = async (message: string) => { const s = await signMessage(message); signatures.push(s); return s }
  const stanzas = [await phraseStanza(identity, phrase), await passkey.stanza(identity), await walletStanza(identity)]
  const unlocks: KeystoreUnlock[] = [{ recoveryPhrase: phrase }, { passkey: passkey.evaluator }, { signMessage: recordedSign }]
  const errors: Error[] = []
  const openAll = async () => {
    for (const unlock of unlocks) {
      for (const includeRevoked of [false, true] as const) {
        errors.push(await failure(includeRevoked ? openEncryptionIdentity({ account: ACCOUNT, unlock, includeRevoked }) : openEncryptionIdentity({ account: ACCOUNT, unlock })))
      }
    }
  }
  try {
    await openAll() // no registration
    const { manifest, keystoreTx } = await register(identity, stanzas, { served: null })
    await openAll() // unavailable
    manifests.set(keystoreTx, () => new Response('<html>'))
    await openAll() // not a manifest
    const altered = new Uint8Array(manifest)
    altered[altered.length - 1]! ^= 1
    manifests.set(keystoreTx, () => new Response(altered as BodyInit))
    await openAll() // unlocked, then the payload doesn't authenticate
    errors.push(await failure(openEncryptionIdentity({ account: ACCOUNT, unlock: { recoveryPhrase: `${phrase} zoo` } })))
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  expect(signatures.length).toBeGreaterThan(0)
  expect(passkey.outputs.length).toBeGreaterThan(0)
  const text = (value: unknown): string =>
    value instanceof Error
      ? [value.message, value.stack, ...Object.getOwnPropertyNames(value).map((k) => text((value as never)[k]))].join('\n')
      : typeof value === 'string' ? value : JSON.stringify(value) ?? ''
  const output = [...errors.map(text), ...spies.flatMap((spy) => spy.mock.calls.flat().map(text))].join('\n').toLowerCase()
  const secretBytes = [identity.secret, ...passkey.outputs]
  const secrets = [
    phrase.split(' ').slice(0, 3).join(' '),
    ...signatures.map((s) => s.slice(2, 66)),
    ...secretBytes.flatMap((b) => [bytesToHex(b).slice(2), Buffer.from(b).toString('base64').slice(0, 40), [...b].join(',')]),
  ]
  for (const secret of secrets) expect(output.includes(secret.toLowerCase())).toBe(false)
})
