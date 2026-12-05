import { describe, expect, test } from 'bun:test'
import { SchemaEncoder } from '@ethereum-attestation-service/eas-sdk'
import { CLAIM_ASK_SCHEMA_DEF, CLAIM_SCHEMA_DEF, claimKeyDigest } from '@seedprotocol/eas'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { recoverMessageAddress } from 'viem'
import { claimKeySignature, encodeClaimAskData, encodeClaimData } from './index'

const uid = (n: number) => `0x${n.toString(16).padStart(64, '0')}`
const CONTRIBUTOR = '0x' + '2'.repeat(40)

const decoded = (definition: string, data: `0x${string}`) =>
  Object.fromEntries(new SchemaEncoder(definition).decodeData(data).map((f) => [f.name, String(f.value.value).toLowerCase()]))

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

describe('attestClaim refusals', () => {
  test('refuses an Ask that isn’t by the stand-in seed’s attester, before sending', async () => {
    const { mock } = await import('bun:test')
    const { CLAIM_ASK_SCHEMA_UID } = await import('@seedprotocol/eas')
    const OWNER = '0x' + '1'.repeat(40)
    const MALLORY = '0x' + '4'.repeat(40)
    const askKey = generatePrivateKey()
    const records: Record<string, { attester: string; schema: string; refUID: string; data: `0x${string}` }> = {
      [uid(1)]: { attester: CONTRIBUTOR, schema: uid(9), refUID: uid(0), data: '0x' }, // identity
      [uid(2)]: { attester: MALLORY, schema: CLAIM_ASK_SCHEMA_UID, refUID: uid(3), data: encodeClaimAskData(privateKeyToAccount(askKey).address) },
      [uid(3)]: { attester: OWNER, schema: uid(9), refUID: uid(0), data: '0x' }, // stand-in
    }
    let sent = 0
    const real = await import('../../helpers/easRecords')
    mock.module('../../helpers/easRecords', () => ({
      ...real,
      readLive: async (id: string) => ({ uid: id, revocationTime: 0n, ...records[id]! }),
      senderFor: () => ({ txSender: { address: CONTRIBUTOR } }),
      requireSchema: async () => {},
      attestRecord: async () => {
        sent++
        return uid(7)
      },
    }))
    // @ts-expect-error The query makes Bun load a fresh copy that sees the mock; tsc can't resolve it.
    const { attestClaim } = await import('./index?refusal')
    await expect(attestClaim({ identityUid: uid(1), askUid: uid(2), askKey })).rejects.toThrow(/not by the stand-in seed's attester/)
    expect(sent).toBe(0)
  })
})
