import {
  CLAIM_ASK_SCHEMA_UID,
  CLAIM_SCHEMA_UID,
  claimKeyDigest,
  decodeClaim,
  decodeClaimAsk,
  type PairHalfAttestation,
} from '@seedprotocol/eas'
import { initializeQueryPlatform } from './bootstrap.js'
import type { SeedDependencies } from './assembleSeeds.js'
import { getQueryCacheManager } from './cache/index.js'
import { cachedAnswers, seedAttesters, type ReadAnswer } from './cachedAnswers.js'
import type { PairReadOptions } from './pairs.js'
import { getRemoteQueryDataSource } from './source/index.js'
import type { QueryDataSource } from './source/types.js'

/** The live claim on a stand-in (see {@link getClaims}). Uids are lowercase. */
export type Claim = {
  /** The identity seed that holds the stand-in. */
  identityUid: string
  claimUid: string
  /** The Ask the Claim answers; null when the stand-in's attester claimed it for their own identity. */
  askUid: string | null
  /** The Claim's `timeCreated` (unix seconds). */
  timeCreated: number
}

const BYTES32 = /^0x[0-9a-f]{64}$/

const isRevoked = (att: PairHalfAttestation): boolean => att.revoked || att.revocationTime > 0

/** Earlier `timeCreated`, then the smaller uid, first. */
const oldestFirst = (a: PairHalfAttestation, b: PairHalfAttestation) =>
  a.timeCreated - b.timeCreated || (a.id < b.id ? -1 : 1)

type DecodedClaim = PairHalfAttestation & { identity: string; keySignature: string }

function listAttestations(source: QueryDataSource): NonNullable<QueryDataSource['listAttestations']> {
  if (!source.listAttestations) throw new Error('This query source cannot list attestations.')
  return source.listAttestations.bind(source)
}

/** viem's `recoverMessageAddress`, loaded once; viem is an optional peer of this package. */
let recoverMessage: ((args: { message: { raw: `0x${string}` }; signature: `0x${string}` }) => Promise<string>) | undefined
async function loadRecover() {
  if (!recoverMessage) {
    try {
      const { recoverMessageAddress } = await import('viem')
      recoverMessage = recoverMessageAddress
    } catch (error) {
      throw new Error('Reading claims needs viem, an optional peer of @seedprotocol/query. Install viem.', { cause: error })
    }
  }
  return recoverMessage
}

/** Rule 3: the Ask's key signed this Claim's Ask uid, identity and attester. False for any malformed signature. */
async function signedByAskKey(claim: DecodedClaim, ask: PairHalfAttestation, key: string): Promise<boolean> {
  if (claim.keySignature.length !== 2 + 65 * 2) return false
  const recover = await loadRecover()
  try {
    const digest = claimKeyDigest({ askUid: ask.id, identityUid: claim.identity, attester: claim.attester })
    const signer = await recover({ message: { raw: digest }, signature: claim.keySignature as `0x${string}` })
    return signer.toLowerCase() === key
  } catch {
    return false
  }
}

/**
 * The live claim of each of `standIns` (lowercase), and what each answer depends on. One request
 * for the stand-ins, one for their Asks, one for the Claims on them or their Asks, and one for the
 * claimed identities.
 */
async function readClaims(source: QueryDataSource, standIns: string[]): Promise<Map<string, ReadAnswer<Claim | null>>> {
  const out = new Map<string, ReadAnswer<Claim | null>>()
  const attesters = await seedAttesters(source, standIns)
  const live = standIns.filter((uid) => attesters.has(uid))
  const list = listAttestations(source)

  const asks = live.length === 0 ? [] : await list({ schemaUids: [CLAIM_ASK_SCHEMA_UID], refUIDs: live })
  const askById = new Map(asks.map((ask) => [ask.id, ask]))
  const claims: DecodedClaim[] = []
  if (live.length > 0) {
    for (const att of await list({ schemaUids: [CLAIM_SCHEMA_UID], refUIDs: [...live, ...askById.keys()] })) {
      const data = decodeClaim(att)
      if (data) claims.push({ ...att, ...data })
    }
  }
  const identityAttesters = await seedAttesters(source, [...new Set(claims.map((claim) => claim.identity))])

  for (const standIn of standIns) {
    const owner = attesters.get(standIn)
    const ownAsks = asks.filter((ask) => ask.refUID === standIn)
    const ownClaims = claims.filter((claim) => claim.refUID === standIn || ownAsks.some((ask) => ask.id === claim.refUID))
    const dependencies: SeedDependencies = {
      // A new Ask on the stand-in, or a new Claim on it or one of its Asks.
      refUIDs: [standIn, ...ownAsks.map((ask) => ask.id)],
      // The stand-in, its Asks, their Claims and the claimed identities, revoked (or created, for a stand-in not yet listed).
      ids: [standIn, ...ownAsks.map((ask) => ask.id), ...ownClaims.map((claim) => claim.id), ...new Set(ownClaims.map((claim) => claim.identity))],
    }

    const candidates: DecodedClaim[] = []
    if (owner) {
      // Rules 2, 3 and 5: per Ask by the stand-in's attester, the first Claim its key signed, revoked or not.
      for (const ask of ownAsks) {
        if (ask.attester !== owner) continue
        const key = decodeClaimAsk(ask)?.key
        if (!key) continue
        const onAsk = ownClaims.filter((claim) => claim.refUID === ask.id).sort(oldestFirst)
        for (const claim of onAsk) {
          if (!(await signedByAskKey(claim, ask, key))) continue
          if (!isRevoked(claim) && !isRevoked(ask)) candidates.push(claim)
          break
        }
      }
      // The stand-in's attester claiming it for an identity of their own needs no Ask.
      for (const claim of ownClaims) {
        if (claim.refUID === standIn && claim.attester === owner && !isRevoked(claim)) candidates.push(claim)
      }
    }

    // Rule 4: the Claim's attester attested the identity, which is live. Rule 6: the newest wins.
    const winner = candidates
      .filter((claim) => identityAttesters.get(claim.identity) === claim.attester)
      .sort(oldestFirst)
      .at(-1)
    out.set(standIn, {
      answer: winner
        ? { identityUid: winner.identity, claimUid: winner.id, askUid: winner.refUID === standIn ? null : winner.refUID, timeCreated: winner.timeCreated }
        : null,
      dependencies,
    })
  }
  return out
}

/**
 * The live claim on each stand-in, keyed by the uids as given; a stand-in with none gets no entry.
 * The owner (the stand-in seed's attester) attests an Ask whose refUID is the stand-in, naming a
 * one-off key; the contributor answers with a Claim whose refUID is the Ask, naming their
 * identity and signed by that key over {@link claimKeyDigest}. A Claim is live when:
 *
 * 1. it isn't revoked;
 * 2. its Ask isn't revoked and is by the stand-in's attester;
 * 3. its `key_signature` recovers to the Ask's `key`;
 * 4. its attester attested `identity`, a live seed;
 * 5. it is the first Claim on its Ask that passes 3, revoked or not, so a link works once;
 * 6. it is the newest Claim on the stand-in that passes 1–5.
 *
 * A Claim whose refUID is the stand-in itself, by the stand-in's attester, needs no Ask or
 * signature and is live under rules 1, 4 and 6. A claim is read as it stands now, whatever Version
 * of a post names the stand-in.
 */
export async function getClaims(standInUids: readonly string[], options?: PairReadOptions): Promise<Map<string, Claim>> {
  const wanted = [...new Set(standInUids.map((uid) => uid.trim().toLowerCase()).filter((uid) => BYTES32.test(uid)))]
  const out = new Map<string, Claim>()
  if (wanted.length === 0) return out
  await initializeQueryPlatform({ source: 'remote' })
  const source = getRemoteQueryDataSource()
  const useCache = options?.cache !== false && getQueryCacheManager().enabled
  const answers = await cachedAnswers(source, wanted, (uid) => `claim:standIn:${uid}`, (missing) => readClaims(source, missing), useCache)
  for (const uid of standInUids) {
    const answer = answers.get(uid.trim().toLowerCase())
    // A copy: the answer may be the cached object.
    if (answer) out.set(uid, { ...answer })
  }
  return out
}

/** The stand-ins `identityUid` holds and what the answer depends on. */
async function readClaimsByIdentity(source: QueryDataSource, identity: string): Promise<ReadAnswer<string[]>> {
  const attester = (await seedAttesters(source, [identity])).get(identity)
  if (!attester) return { answer: [], dependencies: { refUIDs: [], ids: [identity] } }

  const list = listAttestations(source)
  const refs = new Set<string>()
  for (const att of await list({ schemaUids: [CLAIM_SCHEMA_UID], attesters: [attester] })) {
    if (decodeClaim(att)?.identity === identity) refs.add(att.refUID)
  }
  // A Claim's refUID is its Ask, or the stand-in for the owner's own claim.
  const asks = refs.size === 0 ? [] : await list({ schemaUids: [CLAIM_ASK_SCHEMA_UID], ids: [...refs] })
  const askTarget = new Map(asks.map((ask) => [ask.id, ask.refUID]))
  const standIns = [...new Set([...refs].map((ref) => askTarget.get(ref) ?? ref))]

  const read = standIns.length === 0 ? new Map<string, ReadAnswer<Claim | null>>() : await readClaims(source, standIns)
  const held: { standIn: string; claim: Claim }[] = []
  const refUIDs = new Set<string>()
  const ids = new Set<string>([identity])
  for (const [standIn, { answer, dependencies }] of read) {
    for (const uid of dependencies.refUIDs) refUIDs.add(uid)
    for (const uid of dependencies.ids) ids.add(uid)
    if (answer?.identityUid === identity) held.push({ standIn, claim: answer })
  }
  held.sort((a, b) => b.claim.timeCreated - a.claim.timeCreated || (a.claim.claimUid < b.claim.claimUid ? 1 : -1))
  return {
    answer: held.map(({ standIn }) => standIn),
    dependencies: {
      refUIDs: [...refUIDs],
      ids: [...ids],
      // A new or revoked Claim by the identity's attester.
      halves: { schemaIds: [CLAIM_SCHEMA_UID], addresses: [attester] },
    },
  }
}

/**
 * The stand-ins whose live claim (by the rules of {@link getClaims}) names `identityUid`, newest
 * claim first, so a host can list posts that name either the identity or a stand-in it holds.
 */
export async function claimsByIdentity(identityUid: string, options?: PairReadOptions): Promise<string[]> {
  const identity = identityUid.trim().toLowerCase()
  if (!BYTES32.test(identity)) return []
  await initializeQueryPlatform({ source: 'remote' })
  const source = getRemoteQueryDataSource()
  const useCache = options?.cache !== false && getQueryCacheManager().enabled
  const answers = await cachedAnswers(
    source,
    [identity],
    (uid) => `claim:identity:${uid}`,
    async () => new Map([[identity, await readClaimsByIdentity(source, identity)]]),
    useCache,
  )
  // A copy: the answer may be the cached array.
  return [...(answers.get(identity) ?? [])]
}
