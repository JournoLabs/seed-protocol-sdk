import { beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import {
  CLAIM_ASK_SCHEMA_DEF,
  CLAIM_ASK_SCHEMA_UID,
  CLAIM_SCHEMA_DEF,
  CLAIM_SCHEMA_UID,
  claimKeyDigest,
  decodeEasData,
  seedSchemaUid,
} from '@seedprotocol/eas'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { recoverMessageAddress } from 'viem'
import { claimKeySignature, encodeClaimAskData, encodeClaimData } from './index'

const uid = (n: number) => `0x${n.toString(16).padStart(64, '0')}`
const CONTRIBUTOR = '0x' + '2'.repeat(40)

const decoded = (definition: string, data: `0x${string}`) =>
  Object.fromEntries(decodeEasData(definition, data).map((f) => [f.name, String(f.value).toLowerCase()]))

describe('claimKeySignature', () => {
  test('recovers to the Ask key over the claim digest', async () => {
    const askKey = generatePrivateKey()
    const signature = await claimKeySignature({ askKey, askUid: uid(1), identityUid: uid(2), attester: CONTRIBUTOR })
    const signer = await recoverMessageAddress({
      message: { raw: claimKeyDigest({ askUid: uid(1), identityUid: uid(2), attester: CONTRIBUTOR }) },
      signature,
    })
    expect(signer).toBe(privateKeyToAccount(askKey).address)
  })

  test('names the attester, so another wallet cannot reuse it', async () => {
    const askKey = generatePrivateKey()
    const signature = await claimKeySignature({ askKey, askUid: uid(1), identityUid: uid(2), attester: CONTRIBUTOR })
    const signer = await recoverMessageAddress({
      message: { raw: claimKeyDigest({ askUid: uid(1), identityUid: uid(2), attester: '0x' + '3'.repeat(40) }) },
      signature,
    })
    expect(signer).not.toBe(privateKeyToAccount(askKey).address)
  })
})

describe('claim data', () => {
  test('an Ask names the key address', () => {
    const key = privateKeyToAccount(generatePrivateKey()).address
    expect(decoded(CLAIM_ASK_SCHEMA_DEF, encodeClaimAskData(key))).toEqual({ key: key.toLowerCase() })
  })

  test('a Claim names the identity and the signature, empty for the owner’s own identity', () => {
    expect(decoded(CLAIM_SCHEMA_DEF, encodeClaimData({ identityUid: uid(5), keySignature: '0xABCD' }))).toEqual({
      identity: uid(5),
      key_signature: '0xabcd',
    })
    expect(decoded(CLAIM_SCHEMA_DEF, encodeClaimData({ identityUid: uid(5) }))).toEqual({ identity: uid(5), key_signature: '0x' })
  })
})

describe('attestClaim and attestClaimAsk before sending', () => {
  const OWNER = '0x' + '1'.repeat(40)
  const MALLORY = '0x' + '4'.repeat(40)
  const SEED_SCHEMA = seedSchemaUid('bytes32 identity')
  const NAMING_SCHEMA = seedSchemaUid('bytes32 schemaId,string name')
  const IDENTITY = uid(1)
  const ASK = uid(2)
  const STAND_IN = uid(3)
  const askKey = generatePrivateKey()
  type Record_ = { attester: string; schema: string; refUID: string; data: `0x${string}` }
  let records: Record<string, Record_>
  let sender = CONTRIBUTOR
  let sent = 0
  /** Claims the indexer lists on the Ask; an Error when it can't be reached. */
  let listed: unknown[] | Error = []
  let claims: typeof import('./index')

  beforeAll(async () => {
    const realRecords = await import('../../helpers/easRecords')
    mock.module('../../helpers/easRecords', () => ({
      ...realRecords,
      readLive: async (id: string) => ({ uid: id, revocationTime: 0n, ...records[id]! }),
      senderFor: () => ({ txSender: { address: sender } }),
      requireSchema: async () => {},
      attestRecord: async () => {
        sent++
        return uid(7)
      },
    }))
    const definitions: Record<string, string> = { [SEED_SCHEMA]: 'bytes32 identity', [NAMING_SCHEMA]: 'bytes32 schemaId,string name' }
    const realRegistry = await import('../../helpers/schemaRegistry')
    mock.module('../../helpers/schemaRegistry', () => ({
      ...realRegistry,
      getSchemaRecord: async (id: string) => (definitions[id] ? { uid: id, schema: definitions[id] } : null),
    }))
    const realEas = await import('@seedprotocol/eas')
    mock.module('@seedprotocol/eas', () => ({
      ...realEas,
      getAttestationsFromEas: async () => {
        if (listed instanceof Error) throw listed
        return listed
      },
    }))
    // @ts-expect-error The query makes Bun load a fresh copy that sees the mocks; tsc can't resolve it.
    claims = await import('./index?mocked')
  })

  beforeEach(() => {
    const seed = { schema: SEED_SCHEMA, refUID: uid(0), data: '0x' as const }
    records = {
      [IDENTITY]: { ...seed, attester: CONTRIBUTOR },
      [ASK]: { attester: OWNER, schema: CLAIM_ASK_SCHEMA_UID, refUID: STAND_IN, data: encodeClaimAskData(privateKeyToAccount(askKey).address) },
      [STAND_IN]: { ...seed, attester: OWNER },
    }
    sender = CONTRIBUTOR
    sent = 0
    listed = []
  })

  const claim = () => claims.attestClaim({ identityUid: IDENTITY, askUid: ASK, askKey })
  /** A Claim on the Ask as the indexer lists it, signed by `key`. */
  const claimBy = async (key: `0x${string}`, revoked = false) => ({
    id: uid(8),
    schemaId: CLAIM_SCHEMA_UID,
    attester: MALLORY,
    refUID: ASK,
    revoked,
    decodedDataJson: JSON.stringify([
      { name: 'identity', value: { value: uid(6) } },
      { name: 'key_signature', value: { value: await claimKeySignature({ askKey: key, askUid: ASK, identityUid: uid(6), attester: MALLORY }) } },
    ]),
  })

  test('sends a Claim between Seeds on an unanswered Ask', async () => {
    expect(await claim()).toEqual({ uid: uid(7) })
    expect(sent).toBe(1)
  })

  test('refuses an Ask that isn’t by the stand-in seed’s attester', async () => {
    records[ASK]!.attester = MALLORY
    await expect(claim()).rejects.toThrow(/not by the stand-in seed's attester/)
    expect(sent).toBe(0)
  })

  // Batch 20 item 8
  test('refuses an identity or a stand-in that is a live attestation but not a Seed', async () => {
    for (const change of [{ schema: NAMING_SCHEMA }, { schema: uid(9) }, { refUID: uid(5) }]) {
      const seeds = records
      records = { ...seeds, [IDENTITY]: { ...seeds[IDENTITY]!, ...change } }
      await expect(claim()).rejects.toThrow(`The identity seed ${IDENTITY} is not a Seed`)
      records = { ...seeds, [STAND_IN]: { ...seeds[STAND_IN]!, ...change } }
      await expect(claim()).rejects.toThrow(`The stand-in seed ${STAND_IN} is not a Seed`)
      sender = OWNER
      await expect(claims.attestClaimAsk({ standInUid: STAND_IN })).rejects.toThrow('is not a Seed')
      sender = CONTRIBUTOR
      records = seeds
    }
    expect(sent).toBe(0)
  })

  test('refuses an Ask its key already signed a Claim on, revoked or not', async () => {
    for (const revoked of [false, true]) {
      listed = [await claimBy(askKey, revoked)]
      await expect(claim()).rejects.toThrow(`already answered by Claim ${uid(8)}`)
    }
    expect(sent).toBe(0)
  })

  test("sends past a Claim that another key signed, which readers don't count", async () => {
    listed = [await claimBy(generatePrivateKey())]
    await claim()
    expect(sent).toBe(1)
  })

  test('sends with a warning when the indexer can’t be read', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      listed = new Error('indexer down')
      await claim()
      expect(sent).toBe(1)
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })
})
