import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/bootstrap.js', () => ({
  initializeQueryPlatform: vi.fn().mockResolvedValue(undefined),
}))

import { privateKeyToAccount } from 'viem/accounts'
import { BaseEasClient, BaseQueryClient, CLAIM_ASK_SCHEMA_UID, CLAIM_SCHEMA_UID, claimKeyDigest } from '@seedprotocol/eas'
import { claimsByIdentity, getClaims, resetQueryCacheManager } from '../src/index'

/**
 * Claim reads against a fake EAS indexer: every request's `where` is evaluated over an in-memory
 * list of attestations, so the reads run through the real EAS request code.
 */
type Att = {
  id: string
  schemaId: string
  attester: string
  recipient: string
  refUID: string
  decodedDataJson: string
  timeCreated: number
  revoked: boolean
  revocationTime: number
}

const ZERO = '0x' + '0'.repeat(64)
const ZERO_ADDRESS = '0x' + '0'.repeat(40)
const OWNER = '0x' + '1'.repeat(40) // attests the stand-in
const CONTRIBUTOR = '0x' + '2'.repeat(40)
const OTHER = '0x' + '3'.repeat(40)
const SEED_SCHEMA = '0x' + 'e'.repeat(64)

const NOW = Math.floor(Date.now() / 1000)
const T0 = NOW - 100_000

let attestations: Att[] = []
let requests: string[] = []
let next = 1

function attest(fields: Partial<Att> & Pick<Att, 'attester' | 'schemaId' | 'timeCreated'>): string {
  const id = '0x' + (next++).toString(16).padStart(64, '0')
  attestations.push({ id, recipient: ZERO_ADDRESS, refUID: ZERO, decodedDataJson: '[]', revoked: false, revocationTime: 0, ...fields })
  return id
}

function revoke(uid: string, at: number) {
  const a = attestations.find((x) => x.id === uid)!
  a.revoked = true
  a.revocationTime = at
}

const fields = (list: [name: string, type: string, value: string][]) =>
  JSON.stringify(list.map(([name, type, value]) => ({ name, type, signature: `${type} ${name}`, value: { name, type, value } })))

const seed = (attester: string, t = T0) => attest({ attester, schemaId: SEED_SCHEMA, timeCreated: t })

/** An Ask on `standIn` by `by`, with a fresh key; returns the Ask uid and a signer for Claims on it. */
function ask(standIn: string, by: string, t: number) {
  const key = privateKeyToAccount(('0x' + (next + 0x1000).toString(16).padStart(64, '0')) as `0x${string}`)
  const uid = attest({ attester: by, schemaId: CLAIM_ASK_SCHEMA_UID, refUID: standIn, decodedDataJson: fields([['key', 'address', key.address]]), timeCreated: t })
  const sign = (identityUid: string, attester: string) =>
    key.signMessage({ message: { raw: claimKeyDigest({ askUid: uid, identityUid, attester }) } })
  return { uid, sign }
}

function claim(o: { ref: string; by: string; identity: string; signature?: string; to?: string; t: number }): string {
  return attest({
    attester: o.by,
    recipient: o.to ?? OWNER,
    schemaId: CLAIM_SCHEMA_UID,
    refUID: o.ref,
    decodedDataJson: fields([
      ['identity', 'bytes32', o.identity],
      ['key_signature', 'bytes', o.signature ?? '0x'],
    ]),
    timeCreated: o.t,
  })
}

const lower = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : v)

function matches(a: Record<string, unknown>, where: Record<string, any>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return (cond as Record<string, any>[]).every((c) => matches(a, c))
    if (key === 'OR') return (cond as Record<string, any>[]).some((c) => matches(a, c))
    const value = lower(a[key])
    if ('equals' in cond) return value === lower(cond.equals)
    if ('in' in cond) return (cond.in as unknown[]).map(lower).includes(value)
    if ('notIn' in cond) return !(cond.notIn as unknown[]).map(lower).includes(value)
    if ('gt' in cond) return (value as number) > cond.gt
    throw new Error(`unsupported where ${key}`)
  })
}

const RESULT_KEY: Record<string, string> = {
  GetSeedsLean: 'itemSeeds',
  GetPairHalves: 'halves',
  GetAttestationChanges: 'changes',
}

beforeEach(() => {
  attestations = []
  requests = []
  next = 1
  BaseQueryClient.configure({
    getQueryClient: () => ({
      fetchQuery: ({ queryFn }: { queryFn: () => unknown }) => queryFn(),
      getQueryData: () => undefined,
      removeQueries: async () => {},
    }),
  } as never)
  BaseEasClient.configure({
    getEasClient: () =>
      ({
        request: async (doc: any, vars: { where: Record<string, any> }) => {
          const name = doc.definitions[0].name.value as string
          requests.push(name)
          if (name === 'GetSchemas') return { schemas: [] }
          const key = RESULT_KEY[name]
          if (!key) throw new Error(`unexpected request ${name}`)
          return { [key]: attestations.filter((a) => matches(a, vars.where)).sort((a, b) => b.timeCreated - a.timeCreated) }
        },
      }) as never,
  })
  process.env.CACHE_ENABLED = 'false'
  resetQueryCacheManager()
})

afterEach(() => {
  delete process.env.CACHE_ENABLED
  delete process.env.CACHE_TTL
  resetQueryCacheManager()
})

/** A stand-in X by OWNER and the contributor's identity I. */
function standInAndIdentity() {
  return { X: seed(OWNER), I: seed(CONTRIBUTOR) }
}

const claimOf = async (X: string) => (await getClaims([X])).get(X)

describe('getClaims', () => {
  it('a signed Claim on the stand-in’s Ask is live', async () => {
    const { X, I } = standInAndIdentity()
    const A = ask(X, OWNER, T0 + 100)
    expect(await claimOf(X)).toBeUndefined()

    const C = claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: T0 + 200 })
    expect(await claimOf(X)).toEqual({ identityUid: I, claimUid: C, askUid: A.uid, timeCreated: T0 + 200 })
  })

  it('the owner’s own Claim on the stand-in needs no Ask or signature', async () => {
    const X = seed(OWNER)
    const mine = seed(OWNER)
    const C = claim({ ref: X, by: OWNER, identity: mine, t: T0 + 200 })
    expect(await claimOf(X)).toEqual({ identityUid: mine, claimUid: C, askUid: null, timeCreated: T0 + 200 })
  })

  it('a junk Claim before the real one doesn’t spend the Ask', async () => {
    const { X, I } = standInAndIdentity()
    const J = seed(OTHER)
    const A = ask(X, OWNER, T0 + 100)
    claim({ ref: A.uid, by: OTHER, identity: J, t: T0 + 150 })
    claim({ ref: A.uid, by: OTHER, identity: J, signature: await A.sign(I, CONTRIBUTOR), t: T0 + 160 })
    const C = claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: T0 + 200 })
    expect((await claimOf(X))?.claimUid).toBe(C)
  })

  it('a second signed Claim on the same Ask is ignored, even after the first is revoked', async () => {
    const { X, I } = standInAndIdentity()
    const J = seed(OTHER)
    const A = ask(X, OWNER, T0 + 100)
    const C = claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: T0 + 200 })
    claim({ ref: A.uid, by: OTHER, identity: J, signature: await A.sign(J, OTHER), t: T0 + 300 })
    expect((await claimOf(X))?.claimUid).toBe(C)

    revoke(C, T0 + 400)
    expect(await claimOf(X)).toBeUndefined()
  })

  it('revoking the Ask or the Claim ends the claim', async () => {
    const { X, I } = standInAndIdentity()
    const A = ask(X, OWNER, T0 + 100)
    claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: T0 + 200 })
    revoke(A.uid, T0 + 300)
    expect(await claimOf(X)).toBeUndefined()

    const { X: X2, I: I2 } = standInAndIdentity()
    const A2 = ask(X2, OWNER, T0 + 100)
    const C2 = claim({ ref: A2.uid, by: CONTRIBUTOR, identity: I2, signature: await A2.sign(I2, CONTRIBUTOR), t: T0 + 200 })
    revoke(C2, T0 + 300)
    expect(await claimOf(X2)).toBeUndefined()
  })

  it('an Ask or self-claim by another attester is ignored', async () => {
    const { X, I } = standInAndIdentity()
    const A = ask(X, OTHER, T0 + 100)
    claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: T0 + 200 })
    claim({ ref: X, by: CONTRIBUTOR, identity: I, t: T0 + 300 })
    expect(await claimOf(X)).toBeUndefined()
  })

  it('a Claim naming an identity its attester didn’t attest, or a revoked identity, is not live', async () => {
    const { X } = standInAndIdentity()
    const A = ask(X, OWNER, T0 + 100)
    const notTheirs = seed(OTHER)
    claim({ ref: A.uid, by: CONTRIBUTOR, identity: notTheirs, signature: await A.sign(notTheirs, CONTRIBUTOR), t: T0 + 200 })
    expect(await claimOf(X)).toBeUndefined()

    const { X: X2, I: I2 } = standInAndIdentity()
    const A2 = ask(X2, OWNER, T0 + 100)
    claim({ ref: A2.uid, by: CONTRIBUTOR, identity: I2, signature: await A2.sign(I2, CONTRIBUTOR), t: T0 + 200 })
    expect(await claimOf(X2)).toBeDefined()
    revoke(I2, T0 + 300)
    expect(await claimOf(X2)).toBeUndefined()
  })

  it('the newest live Claim across Asks wins', async () => {
    const { X, I } = standInAndIdentity()
    const J = seed(OTHER)
    const A1 = ask(X, OWNER, T0 + 100)
    claim({ ref: A1.uid, by: CONTRIBUTOR, identity: I, signature: await A1.sign(I, CONTRIBUTOR), t: T0 + 200 })
    const A2 = ask(X, OWNER, T0 + 300)
    const C2 = claim({ ref: A2.uid, by: OTHER, identity: J, signature: await A2.sign(J, OTHER), t: T0 + 400 })
    expect(await claimOf(X)).toEqual({ identityUid: J, claimUid: C2, askUid: A2.uid, timeCreated: T0 + 400 })

    revoke(C2, T0 + 500)
    expect((await claimOf(X))?.identityUid).toBe(I)
  })

  it('a malformed key_signature is not live and doesn’t throw', async () => {
    for (const signature of ['0x1234', '0x' + 'ff'.repeat(65), '0x' + '00'.repeat(65)]) {
      const { X, I } = standInAndIdentity()
      const A = ask(X, OWNER, T0 + 100)
      claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature, t: T0 + 200 })
      expect(await claimOf(X)).toBeUndefined()
    }
  })

  it('non-uid stand-ins get no request; unknown and revoked ones get no entry and no claim read', async () => {
    expect(await getClaims(['nope', '0x12'])).toEqual(new Map())
    expect(requests).toEqual([])

    const { X, I } = standInAndIdentity()
    const A = ask(X, OWNER, T0 + 100)
    claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: T0 + 200 })
    revoke(X, T0 + 300)
    const unknown = '0x' + 'ab'.repeat(32)
    expect(await getClaims([X, unknown])).toEqual(new Map())
    expect(requests).toEqual(['GetSeedsLean'])
  })

  it('keys the result by the uids as given', async () => {
    const { X, I } = standInAndIdentity()
    const A = ask(X, OWNER, T0 + 100)
    claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: T0 + 200 })
    const upper = X.toUpperCase().replace('0X', '0x')
    expect((await getClaims([upper])).get(upper)?.identityUid).toBe(I)
  })
})

describe('claimsByIdentity', () => {
  it('lists stand-ins the identity holds, not ones another Claim has since taken', async () => {
    const { X, I } = standInAndIdentity()
    const Y = seed(OWNER)
    const Z = seed(OWNER)
    const J = seed(OTHER)
    const A = ask(X, OWNER, T0 + 100)
    claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: T0 + 200 })
    const B = ask(Y, OWNER, T0 + 100)
    claim({ ref: B.uid, by: CONTRIBUTOR, identity: I, signature: await B.sign(I, CONTRIBUTOR), t: T0 + 300 })
    const C = ask(Z, OWNER, T0 + 100)
    claim({ ref: C.uid, by: CONTRIBUTOR, identity: I, signature: await C.sign(I, CONTRIBUTOR), t: T0 + 150 })
    const C2 = ask(Z, OWNER, T0 + 400)
    claim({ ref: C2.uid, by: OTHER, identity: J, signature: await C2.sign(J, OTHER), t: T0 + 500 })

    expect(await claimsByIdentity(I)).toEqual([Y, X])
    expect(await claimsByIdentity(J)).toEqual([Z])
  })

  it('lists a stand-in its owner claimed for their own identity', async () => {
    const X = seed(OWNER)
    const mine = seed(OWNER)
    claim({ ref: X, by: OWNER, identity: mine, t: T0 + 200 })
    expect(await claimsByIdentity(mine)).toEqual([X])
  })

  it('returns nothing for a uid that isn’t one, or an unknown identity', async () => {
    expect(await claimsByIdentity('nope')).toEqual([])
    expect(await claimsByIdentity('0x' + 'cd'.repeat(32))).toEqual([])
  })
})

describe('claim read cache', () => {
  beforeEach(() => {
    process.env.CACHE_ENABLED = 'true'
    process.env.CACHE_TTL = '3600'
    resetQueryCacheManager()
  })

  const claimReads = () => requests.filter((name) => name === 'GetPairHalves').length

  it('reuses an unchanged answer after checking EAS for changes', async () => {
    const { X, I } = standInAndIdentity()
    const A = ask(X, OWNER, T0 + 100)
    claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: T0 + 200 })
    expect(await claimOf(X)).toBeDefined()
    requests = []
    expect(await claimOf(X)).toBeDefined()
    expect(claimReads()).toBe(0)
  })

  it('a caller changing an answer changes no later read', async () => {
    const { X, I } = standInAndIdentity()
    const A = ask(X, OWNER, T0 + 100)
    const C = claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: T0 + 200 })
    const expected = { identityUid: I, claimUid: C, askUid: A.uid, timeCreated: T0 + 200 }
    for (let read = 0; read < 2; read++) {
      const live = (await claimOf(X))!
      expect(live).toEqual(expected)
      live.identityUid = 'changed'
      const held = await claimsByIdentity(I)
      expect(held).toEqual([X])
      held.push('changed')
    }
    expect(await claimOf(X)).toEqual(expected)
    expect(await claimsByIdentity(I)).toEqual([X])
  })

  it('sees an Ask, a Claim, the stand-in or the identity revoked', async () => {
    for (const which of ['ask', 'claim', 'standIn', 'identity'] as const) {
      const { X, I } = standInAndIdentity()
      const A = ask(X, OWNER, T0 + 100)
      const C = claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: T0 + 200 })
      expect(await claimOf(X)).toBeDefined()
      expect(await claimsByIdentity(I)).toEqual([X])
      revoke({ ask: A.uid, claim: C, standIn: X, identity: I }[which], NOW)
      expect(await claimOf(X)).toBeUndefined()
      expect(await claimsByIdentity(I)).toEqual([])
    }
  })

  it('sees a new Ask and Claim on a cached stand-in, and a new Claim by a cached identity', async () => {
    const { X, I } = standInAndIdentity()
    expect(await claimOf(X)).toBeUndefined()
    expect(await claimsByIdentity(I)).toEqual([])

    const A = ask(X, OWNER, NOW)
    claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: NOW })
    expect((await claimOf(X))?.identityUid).toBe(I)
    expect(await claimsByIdentity(I)).toEqual([X])
  })

  it('sees a new Claim on an Ask that was already cached', async () => {
    const { X, I } = standInAndIdentity()
    const A = ask(X, OWNER, T0 + 100)
    expect(await claimOf(X)).toBeUndefined()
    expect(await claimsByIdentity(I)).toEqual([])

    claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: NOW })
    expect((await claimOf(X))?.askUid).toBe(A.uid)
    expect(await claimsByIdentity(I)).toEqual([X])
  })

  it('sees another Claim take the stand-in from a cached identity', async () => {
    const { X, I } = standInAndIdentity()
    const J = seed(OTHER)
    const A = ask(X, OWNER, T0 + 100)
    claim({ ref: A.uid, by: CONTRIBUTOR, identity: I, signature: await A.sign(I, CONTRIBUTOR), t: T0 + 200 })
    expect(await claimsByIdentity(I)).toEqual([X])

    const B = ask(X, OWNER, NOW)
    claim({ ref: B.uid, by: OTHER, identity: J, signature: await B.sign(J, OTHER), t: NOW })
    expect(await claimsByIdentity(I)).toEqual([])
  })
})
