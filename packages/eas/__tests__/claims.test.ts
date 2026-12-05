import { beforeEach, describe, expect, it } from 'vitest'
import type { GraphQLClient } from 'graphql-request'
import {
  CLAIM_ASK_SCHEMA_DEF,
  CLAIM_ASK_SCHEMA_NAME,
  CLAIM_ASK_SCHEMA_UID,
  CLAIM_SCHEMA_DEF,
  CLAIM_SCHEMA_NAME,
  CLAIM_SCHEMA_UID,
  STAFF_SCHEMA_UID,
} from '../src/constants.js'
import { claimKeyDigest, decodeClaim, decodeClaimAsk, getAttestationsFromEas } from '../src/claims.js'
import { seedSchemaUid } from '../src/seedSchemaUid.js'
import { BaseEasClient } from '../src/EasClient/BaseEasClient.js'
import { BaseQueryClient } from '../src/QueryClient/BaseQueryClient.js'

const uid = (n: number) => '0x' + n.toString(16).padStart(64, '0')
const address = (n: number) => '0x' + n.toString(16).padStart(40, '0')

type Field = { name: string; type: string; value: string }
const json = (fields: Field[]) =>
  JSON.stringify(fields.map(({ name, type, value }) => ({ name, type, signature: `${type} ${name}`, value: { name, type, value } })))

describe('claim schemas', () => {
  it('pins the UIDs of their definitions', () => {
    expect(CLAIM_ASK_SCHEMA_DEF).toBe('address key')
    expect(CLAIM_SCHEMA_DEF).toBe('bytes32 identity,bytes key_signature')
    expect(CLAIM_ASK_SCHEMA_UID).toBe(seedSchemaUid(CLAIM_ASK_SCHEMA_DEF))
    expect(CLAIM_SCHEMA_UID).toBe(seedSchemaUid(CLAIM_SCHEMA_DEF))
    expect(CLAIM_ASK_SCHEMA_NAME).toBe('seedprotocol.claimAsk')
    expect(CLAIM_SCHEMA_NAME).toBe('seedprotocol.claim')
  })
})

describe('claimKeyDigest', () => {
  it('is keccak256 of the packed Ask uid, identity uid and attester', () => {
    // keccak256(encodePacked(['bytes32', 'bytes32', 'address'], [uid(1), uid(2), address(0xabc)])), from viem.
    expect(claimKeyDigest({ askUid: uid(1), identityUid: uid(2), attester: address(0xabc) })).toBe(EXPECTED_DIGEST)
  })

  it('ignores case', () => {
    const upper = claimKeyDigest({
      askUid: uid(0xab).toUpperCase().replace('0X', '0x'),
      identityUid: uid(2),
      attester: address(0xabc).toUpperCase().replace('0X', '0x'),
    })
    expect(upper).toBe(claimKeyDigest({ askUid: uid(0xab), identityUid: uid(2), attester: address(0xabc) }))
  })

  it('refuses values that are not a uid or an address', () => {
    expect(() => claimKeyDigest({ askUid: '0x12', identityUid: uid(2), attester: address(1) })).toThrow()
    expect(() => claimKeyDigest({ askUid: uid(1), identityUid: uid(2), attester: '0x12' })).toThrow()
  })
})

describe('claim decoders', () => {
  it('decodes an Ask, lowercase', () => {
    const ask = { schemaId: CLAIM_ASK_SCHEMA_UID, decodedDataJson: json([{ name: 'key', type: 'address', value: '0xAbC' + '0'.repeat(37) }]) }
    expect(decodeClaimAsk(ask)).toEqual({ key: '0xabc' + '0'.repeat(37) })
  })

  it('decodes a Claim, with 0x for an empty signature', () => {
    const data = (sig: string) =>
      json([
        { name: 'identity', type: 'bytes32', value: uid(5) },
        { name: 'key_signature', type: 'bytes', value: sig },
      ])
    expect(decodeClaim({ schemaId: CLAIM_SCHEMA_UID, decodedDataJson: data('0xABCD') })).toEqual({ identity: uid(5), keySignature: '0xabcd' })
    expect(decodeClaim({ schemaId: CLAIM_SCHEMA_UID, decodedDataJson: data('0x') })).toEqual({ identity: uid(5), keySignature: '0x' })
  })

  it('returns null for another schema or bad data', () => {
    const ask = json([{ name: 'key', type: 'address', value: address(1) }])
    expect(decodeClaimAsk({ schemaId: STAFF_SCHEMA_UID, decodedDataJson: ask })).toBeNull()
    expect(decodeClaimAsk({ schemaId: CLAIM_ASK_SCHEMA_UID, decodedDataJson: json([{ name: 'key', type: 'address', value: '0x12' }]) })).toBeNull()
    expect(decodeClaim({ schemaId: CLAIM_SCHEMA_UID, decodedDataJson: ask })).toBeNull()
    expect(
      decodeClaim({
        schemaId: CLAIM_SCHEMA_UID,
        decodedDataJson: json([
          { name: 'identity', type: 'bytes32', value: uid(5) },
          { name: 'key_signature', type: 'bytes', value: 'zz' },
        ]),
      }),
    ).toBeNull()
    expect(decodeClaim({ schemaId: CLAIM_SCHEMA_UID, decodedDataJson: 'not json' })).toBeNull()
  })
})

describe('getAttestationsFromEas', () => {
  let wheres: any[] = []
  let respond: (where: any) => unknown[] = () => []
  const row = (n: number, timeCreated: number, extra: Record<string, unknown> = {}) => ({
    id: uid(n).toUpperCase().replace('0X', '0x'),
    schemaId: CLAIM_SCHEMA_UID,
    attester: address(1).toUpperCase().replace('0X', '0x'),
    recipient: address(0),
    refUID: uid(9),
    decodedDataJson: '[]',
    timeCreated,
    revoked: false,
    revocationTime: 0,
    ...extra,
  })

  beforeEach(() => {
    wheres = []
    respond = () => []
    BaseQueryClient.configure({
      getQueryClient: () => ({
        fetchQuery: ({ queryFn }) => queryFn(),
        getQueryData: () => undefined,
        removeQueries: async () => {},
      }),
    })
    BaseEasClient.configure({
      getEasClient: () =>
        ({
          request: async (_doc: unknown, variables: any) => {
            wheres.push(variables.where)
            return { halves: respond(variables.where) }
          },
        }) as unknown as GraphQLClient,
    })
  })

  it('matches any of refUIDs, attesters and ids under the schema filter', async () => {
    await getAttestationsFromEas({
      schemaUids: [CLAIM_SCHEMA_UID, CLAIM_ASK_SCHEMA_UID],
      refUIDs: [uid(2)],
      attesters: [address(0xab)],
      ids: [uid(3)],
    })
    expect(wheres).toHaveLength(1)
    const [where] = wheres
    expect(where.AND[0]).toEqual({ schemaId: { in: [CLAIM_ASK_SCHEMA_UID, CLAIM_SCHEMA_UID].sort() } })
    expect(where.AND[1].OR).toEqual(
      expect.arrayContaining([
        { refUID: { in: [uid(2)] } },
        { id: { in: [uid(3)] } },
        { attester: { in: [expect.stringMatching(/^0x0+ab$/i)] } },
      ]),
    )
    expect(where.AND[1].OR).toHaveLength(3)
  })

  it('uses a single filter without OR', async () => {
    await getAttestationsFromEas({ schemaUids: [CLAIM_SCHEMA_UID], refUIDs: [uid(2), uid(2)] })
    expect(wheres).toEqual([{ AND: [{ schemaId: { in: [CLAIM_SCHEMA_UID] } }, { refUID: { in: [uid(2)] } }] }])
  })

  it('sends nothing when no list holds a usable value', async () => {
    expect(await getAttestationsFromEas({ schemaUids: [CLAIM_SCHEMA_UID], refUIDs: ['0x12'], attesters: ['nope'] })).toEqual([])
    expect(await getAttestationsFromEas({ schemaUids: [], refUIDs: [uid(1)] })).toEqual([])
    expect(wheres).toEqual([])
  })

  it('splits long lists and returns each attestation once, lowercase, newest first', async () => {
    const refUIDs = Array.from({ length: 250 }, (_, i) => uid(i + 100))
    respond = () => [row(1, 10), row(2, 20, { revocationTime: '30', revoked: true })]
    const out = await getAttestationsFromEas({ schemaUids: [CLAIM_SCHEMA_UID], refUIDs })
    expect(wheres).toHaveLength(2)
    expect(out.map((a) => a.id)).toEqual([uid(2), uid(1)])
    expect(out[0]).toMatchObject({ attester: address(1), revoked: true, revocationTime: 30 })
  })
})

const EXPECTED_DIGEST = '0x9097aefde081a17488c3981f6df1c1486ec480bd696712834d4b0bfa91657656'
