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
