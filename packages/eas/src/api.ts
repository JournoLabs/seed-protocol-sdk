import { checksumAddresses } from './utils.js'
import { easName } from './easNames.js'
import { indexerUid } from './indexerUid.js'
import { pickLatestPropertyAttestationsByRefAndSchema } from './easPropertyCanonical.js'
import { keepAttestationsFromRefAttester } from './easRefAttester.js'
import { withExcludeRevokedFilter } from './easRevokedFilter.js'
import { isSeedAttestation, SEED_REF_FILTER } from './seedAttestation.js'
import { BaseEasClient } from './EasClient/BaseEasClient.js'
import { BaseQueryClient } from './QueryClient/BaseQueryClient.js'
import { getEasEndpoint } from './easEndpoint.js'
import { timedFetchQuery } from './easTiming.js'
import { ARCHIVE_ANCHOR_SCHEMA_UID, LICENSE_OFFER_SCHEMA_UID, VERSION_SCHEMA_UID } from './constants.js'
import {
  GET_PROPERTIES,
  GET_SCHEMAS,
  GET_ATTESTATION_CHANGES,
  GET_SEEDS_LEAN,
  GET_VERSIONS,
} from './queries.js'
import type { Attestation } from './graphql/gql/schema.js'
import { modelSchemaDefinition } from './modelSchemas.js'
import { seedSchemaModelName, seedSchemaUid } from './seedSchemaUid.js'

export type { Attestation, Schema as EASSchema } from './graphql/gql/schema.js'

/**
 * Version attestations of the given seeds, newest first. Filters on {@link VERSION_SCHEMA_UID}:
 * other attestations use seed uids as `refUID` too (PublishedBy sidecars, for one), and one from
 * the seed's own attester would otherwise be taken as its newest version.
 */
export const getItemVersionsFromEas = async ({
  seedUids,
  excludeRevoked = true,
}: {
  seedUids: string[]
  excludeRevoked?: boolean
}): Promise<Attestation[]> => {
  const queryClient = BaseQueryClient.getQueryClient()
  const easClient = BaseEasClient.getEasClient()

  const uids = seedUids.map(indexerUid)
  const versionsOfSeeds = { refUID: { in: uids }, schemaId: { equals: VERSION_SCHEMA_UID } }
  const where = excludeRevoked ? withExcludeRevokedFilter(versionsOfSeeds) : versionsOfSeeds

  const { itemVersions } = (await timedFetchQuery(queryClient, {
    queryKey: [`getVersionsForAllModels`, [...uids].sort(), excludeRevoked],
    queryFn: async () =>
      easClient.request(GET_VERSIONS, {
        where,
      }),
  })) as { itemVersions: Attestation[] }

  return itemVersions
}

/**
 * Bag anchors (ADR 0029) and license offers (ADR 0039) refer to a Version without being one of its
 * properties or a change to them.
 */
const notVersionSidecar = { schemaId: { notIn: [ARCHIVE_ANCHOR_SCHEMA_UID, LICENSE_OFFER_SCHEMA_UID] } }

/**
 * Property attestations of the given Versions: everything that refers to them except bag anchors
 * and license offers.
 */
export const getItemPropertiesFromEas = async ({
  versionUids,
  excludeRevoked = true,
}: {
  versionUids: string[]
  excludeRevoked?: boolean
}): Promise<Attestation[]> => {
  const queryClient = BaseQueryClient.getQueryClient()
  const easClient = BaseEasClient.getEasClient()

  const uids = versionUids.map(indexerUid)
  const onVersions = { refUID: { in: uids }, ...notVersionSidecar }
  const where = excludeRevoked ? withExcludeRevokedFilter(onVersions) : onVersions

  const { itemProperties } = (await timedFetchQuery(queryClient, {
    queryKey: [`getPropertiesForAllModels`, [...uids].sort(), excludeRevoked],
    queryFn: async () =>
      easClient.request(GET_PROPERTIES, {
        where,
      }),
  })) as { itemProperties: Attestation[] }

  return itemProperties
}

/**
 * Canonical properties of the given versions: the newest per version and property schema.
 *
 * By default only attestations from the right accounts count (easRefAttester.ts): a version must
 * be attested by its seed's attester, and a property by its version's. Anyone can attest with any
 * refUID, so without this another account's newer property would win. That costs two more
 * requests (the versions and their seeds); pass `checkAttesters: false` when the versions are
 * already known to be trusted.
 */
export const getCanonicalItemPropertiesFromEas = async ({
  versionUids,
  excludeRevoked,
  checkAttesters = true,
}: {
  versionUids: string[]
  excludeRevoked?: boolean
  checkAttesters?: boolean
}): Promise<Attestation[]> => {
  const itemProperties = await getItemPropertiesFromEas({ versionUids, excludeRevoked })
  if (!checkAttesters || itemProperties.length === 0) {
    return pickLatestPropertyAttestationsByRefAndSchema(itemProperties)
  }

  const easClient = BaseEasClient.getEasClient()
  const { itemVersions } = (await easClient.request(GET_VERSIONS, {
    where: {
      id: { in: [...new Set(itemProperties.map((p) => p.refUID))] },
      schemaId: { equals: VERSION_SCHEMA_UID },
    },
  })) as { itemVersions: Attestation[] }
  const seedUids = [...new Set(itemVersions.map((v) => v.refUID))]
  const { itemSeeds } = (await easClient.request(GET_SEEDS_LEAN, {
    where: { id: { in: seedUids } },
    take: seedUids.length,
    skip: 0,
  })) as { itemSeeds: Attestation[] }

  // A version whose seed EAS didn't return can't be checked, so it doesn't count.
  const knownSeedUids = new Set(itemSeeds.map((seed) => seed.id))
  const trustedVersions = keepAttestationsFromRefAttester(
    itemVersions.filter((version) => knownSeedUids.has(version.refUID)),
    itemSeeds,
  )
  const trustedVersionUids = new Set(trustedVersions.map((version) => version.id))
  const trustedProperties = keepAttestationsFromRefAttester(
    itemProperties.filter((property) => trustedVersionUids.has(property.refUID)),
    trustedVersions,
  )
  return pickLatestPropertyAttestationsByRefAndSchema(trustedProperties)
}

/**
 * Seeds under any of `schemaUids` attested by one of `addresses`: attestations with refUID zero,
 * so a property that shares a model's schema UID isn't returned ({@link SEED_REF_FILTER}).
 */
export const getSeedsFromSchemaUids = async ({
  schemaUids,
  addresses,
  excludeRevoked = true,
}: {
  schemaUids: string[]
  addresses: string[]
  excludeRevoked?: boolean
}) => {
  const attesterAddresses = checksumAddresses(addresses)
  let where: Record<string, unknown> = {
    attester: {
      in: attesterAddresses,
    },
    schemaId: {
      in: schemaUids,
    },
    ...SEED_REF_FILTER,
  }

  if (excludeRevoked) {
    where = withExcludeRevokedFilter(where)
  }

  const queryClient = BaseQueryClient.getQueryClient()
  const easClient = BaseEasClient.getEasClient()

  const { itemSeeds } = (await timedFetchQuery(queryClient, {
    queryKey: [
      `getSeedsForAllModels`,
      excludeRevoked,
      [...schemaUids].sort(),
      [...addresses].sort(),
    ],
    queryFn: async () =>
      easClient.request(GET_SEEDS_LEAN, {
        where,
      }),
  })) as { itemSeeds: Attestation[] }

  return withSeedSchemaNames(itemSeeds)
}

/**
 * Seeds of the model `schemaName`, newest first, revoked ones left out: attestations under
 * `bytes32 <easName(schemaName)>` with the zero resolver, revocable (ADR 0008, ADR 0035), with refUID
 * zero. A same-named single Relation, Image, File or Html property shares that schema UID but always
 * has a refUID, so it isn't returned ({@link SEED_REF_FILTER}). Each seed's
 * `schema.schemaNames` is that EAS name. Names attested onto schemas aren't consulted. With `uidPrefix`,
 * only seeds whose UID starts with it; easscan matches it case-sensitively, so pass it lowercase
 * with `0x`. With `attesters`, only seeds attested by one of them, in any case; values that
 * aren't addresses are ignored, and if none is left there are no seeds. With `timeCreated`, only
 * seeds attested from `gte` up to, not including, `lt` (unix seconds). All apply before `limit`
 * and `skip`. With `earlierNames` (ADR 0043), the seeds attested under a model's earlier names are
 * listed among them, in the same order; each carries the name it is attested under.
 */
export const getSeedsBySchemaName = async (
  schemaName: string,
  limit: number = 10,
  skip?: number,
  options?: {
    uidPrefix?: string
    attesters?: readonly string[]
    timeCreated?: { gte: number; lt: number }
    earlierNames?: readonly string[]
  },
) => {
  const names = [...new Set([schemaName, ...(options?.earlierNames ?? [])].map(easName))]
  const nameBySchemaUid = new Map(names.map((name) => [seedSchemaUid(modelSchemaDefinition(name)).toLowerCase(), name]))
  const skipVal = skip ?? 0
  const uidPrefix = options?.uidPrefix
  const attesters = options?.attesters ? checksumAddresses(options.attesters).sort() : undefined
  if (attesters?.length === 0) return []
  const timeCreated = options?.timeCreated && { gte: options.timeCreated.gte, lt: options.timeCreated.lt }
  const variables = {
    where: withExcludeRevokedFilter({
      ...(uidPrefix !== undefined ? { id: { startsWith: uidPrefix } } : {}),
      ...(attesters ? { attester: { in: attesters } } : {}),
      ...(timeCreated ? { timeCreated } : {}),
      schemaId: names.length === 1 ? { equals: [...nameBySchemaUid.keys()][0]! } : { in: [...nameBySchemaUid.keys()] },
      ...SEED_REF_FILTER,
    }),
    take: limit,
    skip: skipVal,
  }

  const queryClient = BaseQueryClient.getQueryClient()
  const easClient = BaseEasClient.getEasClient()

  const { itemSeeds } = (await timedFetchQuery(queryClient, {
    queryKey: [
      `getSeedsBySchemaName`,
      names.join(','),
      limit,
      skipVal,
      uidPrefix ?? null,
      attesters ?? null,
      timeCreated ?? null,
    ],
    queryFn: async () => easClient.request(GET_SEEDS_LEAN, variables),
  })) as { itemSeeds: Attestation[] }

  // Every seed is under one of `names`, so it is attached here instead of selected (see
  // GET_SEEDS_LEAN). The EAS name, as a read by uid gives it, whatever form `schemaName` came in.
  return itemSeeds.map((seed) =>
    withSchemaNames(seed, [(names.length > 1 && nameBySchemaUid.get(seed.schemaId?.toLowerCase())) || names[0]!]),
  )
}

const withSchemaNames = (seed: Attestation, names: string[]): Attestation =>
  ({ ...seed, schema: { schemaNames: names.map((name) => ({ name })) } }) as Attestation

/** Model names found by endpoint and schema UID. A schema's definition doesn't change. */
const schemaNamesBySchemaUid = new Map<string, string[]>()

const schemaNamesCacheKey = (schemaUid: string): string => {
  let endpoint = ''
  try {
    endpoint = getEasEndpoint()
  } catch {
    // Misconfigured chain: the request itself will fail.
  }
  return `${endpoint}\n${schemaUid.toLowerCase()}`
}

/** Clears the cache of getSchemaNamesBySchemaUids. For tests. */
export const resetSchemaNamesCache = (): void => {
  schemaNamesBySchemaUid.clear()
}

/**
 * The model name of each seed schema in `schemaUids`, keyed by the UID as given: `<name>` of a
 * `bytes32 <name>` schema registered the way Seed registers it ({@link seedSchemaModelName}),
 * as a one-element list. Read from the schema's definition, not from names attested onto it,
 * which anyone can add (ADR 0035). Other schemas are left out. Found names are cached for the
 * process; schemas EAS didn't return are asked again next time.
 */
export const getSchemaNamesBySchemaUids = async (
  schemaUids: string[],
): Promise<Map<string, string[]>> => {
  const result = new Map<string, string[]>()
  const missing: string[] = []
  for (const uid of new Set(schemaUids)) {
    const cached = schemaNamesBySchemaUid.get(schemaNamesCacheKey(uid))
    if (cached) result.set(uid, cached)
    else missing.push(uid)
  }
  if (missing.length === 0) return result

  const queryClient = BaseQueryClient.getQueryClient()
  const easClient = BaseEasClient.getEasClient()
  const { schemas } = (await timedFetchQuery(queryClient, {
    queryKey: [`getSchemaNamesBySchemaUids`, [...missing].sort()],
    queryFn: async () =>
      easClient.request(GET_SCHEMAS, {
        where: { id: { in: missing } },
      }),
  })) as { schemas: Array<{ id: string; schema?: string | null }> }

  const byLowerUid = new Map(missing.map((uid) => [uid.toLowerCase(), uid]))
  for (const schema of schemas ?? []) {
    const uid = byLowerUid.get(schema.id.toLowerCase())
    const name = uid ? seedSchemaModelName(uid, schema.schema) : undefined
    if (!uid || !name) continue
    const names = [name]
    schemaNamesBySchemaUid.set(schemaNamesCacheKey(uid), names)
    result.set(uid, names)
  }
  return result
}

/**
 * Seed attestations whose UID is in `uids`, newest first, with `schema.schemaNames` attached from
 * their `schemaId` (the seeds themselves are fetched without that join, which is slow on easscan).
 * A UID whose attestation has a refUID isn't a seed and is left out ({@link isSeedAttestation}).
 */
export const getSeedsByUidsFromEas = async ({
  uids,
  excludeRevoked = true,
}: {
  uids: string[]
  excludeRevoked?: boolean
}): Promise<Attestation[]> => {
  if (uids.length === 0) return []
  uids = [...new Set(uids.map(indexerUid))]
  const where = excludeRevoked ? withExcludeRevokedFilter({ id: { in: uids } }) : { id: { in: uids } }

  const queryClient = BaseQueryClient.getQueryClient()
  const easClient = BaseEasClient.getEasClient()
  const { itemSeeds } = (await timedFetchQuery(queryClient, {
    queryKey: [`getSeedsByUidsFromEas`, [...uids].sort(), excludeRevoked],
    queryFn: async () => easClient.request(GET_SEEDS_LEAN, { where, take: uids.length, skip: 0 }),
  })) as { itemSeeds: Attestation[] }

  // By UID, so a property's UID could be asked for: it isn't a seed.
  return withSeedSchemaNames((itemSeeds ?? []).filter(isSeedAttestation))
}

/**
 * `seeds` with `schema.schemaNames` set to the model name their schema's definition gives
 * ({@link getSchemaNamesBySchemaUids}), replacing any names the indexer joined in. A seed whose
 * schema isn't a Seed model schema gets none.
 */
export const withSeedSchemaNames = async (seeds: Attestation[]): Promise<Attestation[]> => {
  if (seeds.length === 0) return seeds
  const namesBySchemaUid = await getSchemaNamesBySchemaUids(seeds.map((seed) => seed.schemaId))
  return seeds.map((seed) => withSchemaNames(seed, namesBySchemaUid.get(seed.schemaId) ?? []))
}

export type AttestationChange = {
  id: string
  refUID: string
  timeCreated: number
  /** Unix seconds; 0 when not revoked. */
  revocationTime: number
  schemaId?: string
  attester?: string
  recipient?: string
}

/**
 * Attestations of one of `schemaIds` by, or addressed to, one of `addresses` (attester or
 * recipient). Pair halves (Inclusion, Staff) name their seeds only in their data, so a new offer
 * (refUID zero) can't be found by `refUID` or `id`; its attester and recipient can.
 */
export type AttestationChangeHalves = {
  schemaIds: string[]
  addresses: string[]
}

/** UIDs per `in` filter, so a request body stays a few dozen KB. */
const CHANGES_UIDS_PER_REQUEST = 400

/**
 * Attestations created or revoked after `since` (unix seconds) that reference one of `refUIDs`
 * (new or revoked Versions of a Seed, properties of a Version), are one of `ids` (a revoked Seed),
 * or, with `halves`, are of one of its schemas and by or addressed to one of its addresses.
 * Revoked ones are included: a revocation is a change. Large lists are split over several
 * requests, run concurrently. Addresses come back lowercase.
 */
export const getAttestationChangesSince = async ({
  refUIDs,
  ids,
  halves,
  since,
}: {
  refUIDs: string[]
  ids: string[]
  halves?: AttestationChangeHalves
  since: number
}): Promise<AttestationChange[]> => {
  const changedSince = { OR: [{ timeCreated: { gt: since } }, { revocationTime: { gt: since } }] }
  const filters: Record<string, unknown>[] = []
  const pushChunks = (field: 'refUID' | 'id', uids: string[]) => {
    const unique = [...new Set(uids)].sort()
    for (let i = 0; i < unique.length; i += CHANGES_UIDS_PER_REQUEST) {
      filters.push({ [field]: { in: unique.slice(i, i + CHANGES_UIDS_PER_REQUEST) } })
    }
  }
  pushChunks('refUID', refUIDs)
  pushChunks('id', ids)
  const halfSchemas = [...new Set((halves?.schemaIds ?? []).map((uid) => uid.toLowerCase()))].sort()
  const halfAddresses = checksumAddresses(halves?.addresses ?? []).sort()
  if (halfSchemas.length > 0) {
    for (let i = 0; i < halfAddresses.length; i += CHANGES_UIDS_PER_REQUEST) {
      const chunk = halfAddresses.slice(i, i + CHANGES_UIDS_PER_REQUEST)
      filters.push({
        schemaId: { in: halfSchemas },
        OR: [{ attester: { in: chunk } }, { recipient: { in: chunk } }],
      })
    }
  }
  if (filters.length === 0) return []

  const queryClient = BaseQueryClient.getQueryClient()
  const easClient = BaseEasClient.getEasClient()
  const responses = await Promise.all(
    filters.map((filter) =>
      timedFetchQuery(queryClient, {
        queryKey: [`getAttestationChangesSince`, filter, since],
        queryFn: async () =>
          easClient.request(GET_ATTESTATION_CHANGES, { where: { AND: [filter, changedSince, notVersionSidecar] } }),
      }) as Promise<{ changes: AttestationChange[] }>,
    ),
  )

  const byId = new Map<string, AttestationChange>()
  for (const { changes } of responses) {
    for (const change of changes ?? []) {
      byId.set(change.id, {
        ...change,
        ...(change.attester && { attester: change.attester.toLowerCase() }),
        ...(change.recipient && { recipient: change.recipient.toLowerCase() }),
        ...(change.schemaId && { schemaId: change.schemaId.toLowerCase() }),
      })
    }
  }
  return [...byId.values()]
}

/**
 * Which of `uids` EAS reports, in lowercase. Asks the indexer directly, so a retry waiting on it
 * never gets a cached answer.
 */
export const getReportedAttestationUids = async (uids: readonly string[]): Promise<Set<string>> => {
  const easClient = BaseEasClient.getEasClient()
  const unique = [...new Set(uids.map(indexerUid))]
  const reported = new Set<string>()
  for (let i = 0; i < unique.length; i += CHANGES_UIDS_PER_REQUEST) {
    const { changes } = (await easClient.request(GET_ATTESTATION_CHANGES, {
      where: { id: { in: unique.slice(i, i + CHANGES_UIDS_PER_REQUEST) } },
    })) as { changes: AttestationChange[] }
    for (const change of changes ?? []) reported.add(change.id.toLowerCase())
  }
  return reported
}

export const getSeedUidsBySchemaName = async (schemaName: string, limit: number = 10) => {
  const itemSeeds = await getSeedsBySchemaName(schemaName, limit)
  return itemSeeds.map((seed: Attestation) => seed.id)
}
