import {
  isUnfilledReference,
  setSchemaUidForSchemaDefinition,
  pickLatestPropertyAttestationsByRefAndSchema,
  keepAttestationsFromRefAttester,
} from '@seedprotocol/eas'
import { recordFieldValue, recordKeysOf } from '@seedprotocol/eas/lite'
import { getArweaveUrlForTransaction } from '@seedprotocol/arweave'
import { tryCoerceJsonStringArray } from './listRelationKey.js'
import { newestOfEachList, withoutRenamedLists } from './newestOfEachList.js'
import { modelListRelationKey } from './queryModels.js'
import { enrichImageSeedClone } from './imageRelationEnrichment.js'
import { hydrateArweaveRichTextInItems } from './hydrateArweaveRichText.js'
import { parseEasPropertyMetadata } from './parseEasPropertyMetadata.js'
import { holdsBefore } from './seedAttestations.js'
import {
  setFieldStorageModel,
  setListElementStorageModels,
} from './fieldStorageModel.js'
import { nowSeconds } from './cache/changes.js'
import { getRemoteQueryDataSource } from './source/remote.js'
import type { QueryDataSource } from './source/types.js'
import {
  relationsModeOf,
  type AssembleOptions,
  type AttestationLike,
  type SeedRecord,
  type VersionPin,
} from './types.js'

const IMAGE_SCHEMA = 'image'

type AssembleContext = {
  seedUidToModelType: Map<string, string>
  relatedSeedUids: Set<string>
  /** Related seeds each seed's properties name (what its record depends on besides itself). */
  relatedSeedUidsBySeedUid: Map<string, Set<string>>
  versionUidToSeedUid: Map<string, string>
  assembledItems: Map<string, Record<string, unknown>>
  versionsBySeedUid: Map<string, AttestationLike[]>
  latestVersionUidsBySeedUid: Map<string, string>
  /** Requested seeds left out because every version is revoked; not fetched again as related. */
  droppedSeedUids: Set<string>
  /**
   * The seeds asked for, in order. Only these become records: a related seed is fetched to expand
   * relations into, even when it has the requested schema.
   */
  requestedSeedUids: Set<string>
  /** The property attestations each seed's record is assembled from: its head Version's canonical ones. */
  headPropertiesBySeedUid: Map<string, AttestationLike[]>
  /** The keys (snake and camel) each seed's relation properties were stored under; only these expand. */
  relationKeysBySeedUid: Map<string, Set<string>>
  /** `SeedRecord.readAt` of each requested seed; empty when the source isn't EAS. */
  readAtBySeedUid: Map<string, number>
  /** The attestation each key of each seed's record was written from, for {@link holdsBefore}. */
  keyHoldersBySeedUid: Map<string, Map<string, AttestationLike>>
}

function createAssembleContext(): AssembleContext {
  return {
    seedUidToModelType: new Map(),
    relatedSeedUids: new Set(),
    relatedSeedUidsBySeedUid: new Map(),
    versionUidToSeedUid: new Map(),
    assembledItems: new Map(),
    versionsBySeedUid: new Map(),
    latestVersionUidsBySeedUid: new Map(),
    droppedSeedUids: new Set(),
    requestedSeedUids: new Set(),
    headPropertiesBySeedUid: new Map(),
    relationKeysBySeedUid: new Map(),
    readAtBySeedUid: new Map(),
    keyHoldersBySeedUid: new Map(),
  }
}

/** `SeedRecord.readAt` for a seed read from EAS at `readAt`: no later than the `asOf` it was pinned to. */
export function readAtOf(readAt: number, pin: VersionPin | undefined): number {
  return pin?.asOf === undefined ? readAt : Math.min(pin.asOf, readAt)
}

/** Requested seeds still assembled (not dropped), in request order, with their items. */
function requestedItems(ctx: AssembleContext): Array<[string, Record<string, unknown>]> {
  const items: Array<[string, Record<string, unknown>]> = []
  for (const seedUid of ctx.requestedSeedUids) {
    const item = ctx.assembledItems.get(seedUid)
    if (item) items.push([seedUid, item])
  }
  return items
}

function ensureSeedIdentity(clone: Record<string, unknown>, seedUid: string): void {
  if (!clone.seedUid && !clone.SeedUid) {
    clone.seedUid = seedUid
    clone.SeedUid = seedUid
  } else if (clone.seedUid && !clone.SeedUid) {
    clone.SeedUid = clone.seedUid
  } else if (clone.SeedUid && !clone.seedUid) {
    clone.seedUid = clone.SeedUid
  }
  if (clone.attester && !clone.Attester) {
    clone.Attester = clone.attester
  } else if (clone.Attester && !clone.attester) {
    clone.attester = clone.Attester
  }
}

function addRelatedSeedUid(
  ctx: AssembleContext,
  property: AttestationLike,
  relatedSeedUid: string,
): void {
  ctx.relatedSeedUids.add(relatedSeedUid)
  const seedUid = ctx.versionUidToSeedUid.get(property.refUID)
  if (!seedUid) return
  const related = ctx.relatedSeedUidsBySeedUid.get(seedUid) ?? new Set<string>()
  related.add(relatedSeedUid)
  ctx.relatedSeedUidsBySeedUid.set(seedUid, related)
}

async function processItemProperty(
  ctx: AssembleContext,
  property: AttestationLike,
): Promise<void> {
  const parsed = parseEasPropertyMetadata(property.decodedDataJson)
  if (!parsed.ok) {
    const { id, refUID, schemaId } = property
    if (parsed.reason === 'empty') {
      console.warn(
        '[query] [processItemProperty] empty decodedDataJson for property:',
        id,
        refUID,
        schemaId,
      )
    } else if (parsed.reason === 'parse') {
      console.warn(
        '[query] [processItemProperty] failed to parse decodedDataJson for property:',
        id,
        refUID,
        schemaId,
        parsed.error,
      )
    } else {
      console.warn(
        '[query] [processItemProperty] invalid decodedDataJson structure for property:',
        id,
        refUID,
        schemaId,
      )
    }
    return
  }

  const metadata = parsed.metadata

  const name = metadata.name
  if (!name) {
    return
  }

  const easType = metadata.type
  // A one-field attestation's schema is exactly `<type> <name>`.
  if (easType) setSchemaUidForSchemaDefinition({ text: `${easType} ${name}`, schemaUid: property.schemaId })
  // Null for a removed property (ADR 0021) and a reference never filled: absent from the seed
  const field = recordFieldValue(name, easType, metadata.value)
  if (!field) return
  const { value: propertyValue, isRelation, isList } = field
  if (isRelation) {
    for (const uid of Array.isArray(propertyValue) ? propertyValue : [propertyValue]) {
      addRelatedSeedUid(ctx, property, uid)
    }
  }

  const seedUidForProperty = ctx.versionUidToSeedUid.get(property.refUID)
  if (!seedUidForProperty) {
    return
  }

  const modelName = ctx.seedUidToModelType.get(seedUidForProperty)
  const { key, alias } = recordKeysOf(
    name,
    field,
    isList ? modelListRelationKey(name, modelName || undefined) : undefined,
  )
  const existingItem = ctx.assembledItems.get(seedUidForProperty) || {}
  const holders = ctx.keyHoldersBySeedUid.get(seedUidForProperty) ?? new Map<string, AttestationLike>()
  const relationKeys = ctx.relationKeysBySeedUid.get(seedUidForProperty) ?? new Set<string>()
  for (const recordKey of alias ? [key, alias] : [key]) {
    // Two attestations filling one key: it holds the one SPEC.md picks, whatever order they came in.
    const holder = holders.get(recordKey)
    if (holder && !holdsBefore(property, holder)) continue
    holders.set(recordKey, property)
    existingItem[recordKey] = propertyValue
    if (isRelation) relationKeys.add(recordKey)
    else relationKeys.delete(recordKey)
  }
  ctx.assembledItems.set(seedUidForProperty, existingItem)
  ctx.keyHoldersBySeedUid.set(seedUidForProperty, holders)
  if (relationKeys.size > 0) ctx.relationKeysBySeedUid.set(seedUidForProperty, relationKeys)
}

/** Pins that name a version or a time, by lowercase seed UID. */
function activePins(pins: ReadonlyMap<string, VersionPin>): Map<string, VersionPin> {
  const active = new Map<string, VersionPin>()
  for (const [seedUid, pin] of pins) {
    if (pin.versionUid !== undefined || pin.asOf !== undefined) active.set(seedUid.toLowerCase(), pin)
  }
  return active
}

/** The seed's live version `pin` names (else its newest), if it was created by `pin.asOf`. */
function pinnedVersion(
  versions: AttestationLike[],
  pin: VersionPin,
): AttestationLike | undefined {
  const asOf = pin.asOf
  const candidates =
    asOf === undefined ? versions : versions.filter((v) => v.timeCreated <= asOf)
  if (pin.versionUid === undefined) {
    return [...candidates].sort((a, b) => b.timeCreated - a.timeCreated)[0]
  }
  const needle = pin.versionUid.toLowerCase()
  return candidates.find((v) => v.id.toLowerCase() === needle)
}

async function processSeeds(
  ctx: AssembleContext,
  seeds: AttestationLike[],
  dataSource: QueryDataSource,
  opts: {
    /** Leave out seeds with no version from their attester that isn't revoked. */
    dropUnpublishedSeeds?: boolean
    /**
     * Versions already fetched with `getVersionsForSeeds(…, { includeRevoked: true })` for these
     * seeds (and possibly others, which are ignored), so the request isn't made again.
     */
    versions?: AttestationLike[]
    /** Versions to assemble instead of the latest, by lowercase seed UID (see VersionPin). */
    pins?: ReadonlyMap<string, VersionPin>
    /**
     * Properties of every live version of these seeds, already fetched (see AssembleRequest), so
     * the request isn't made again.
     */
    properties?: readonly AttestationLike[]
  } = {},
): Promise<void> {
  const seedUids: string[] = []

  for (let i = 0; i < seeds.length; i++) {
    const seed = seeds[i]
    if (!seed) continue
    seedUids.push(seed.id)
    const modelType = seed.schema?.schemaNames?.[0]?.name ?? 'unknown'
    ctx.seedUidToModelType.set(seed.id, modelType)

    if (!ctx.assembledItems.has(seed.id)) {
      ctx.assembledItems.set(seed.id, {
        seedUid: seed.id,
        timeCreated: seed.timeCreated,
        attester: seed.attester,
      })
    }
  }

  if (seedUids.length === 0) return

  // Revoked versions come back too (marked), in the same request, only so a seed whose versions
  // were all revoked can be told from one that never had a version; they are never used below.
  const requested = new Set(seedUids)
  const fetchedVersions = opts.versions
    ? opts.versions.filter((v) => requested.has(v.refUID))
    : await dataSource.getVersionsForSeeds(seedUids, { includeRevoked: true })
  // Anyone can attest with any refUID: only the seed's attester's versions count.
  const allVersions = keepAttestationsFromRefAttester(fetchedVersions, seeds)
  const itemVersions = allVersions.filter((v) => v.revoked !== true)

  if (opts.dropUnpublishedSeeds) {
    // Like the SDK (latest published version skips revoked ones): a seed with no version, or
    // whose versions were all revoked, has no published version and is left out.
    const seedsWithLiveVersion = new Set(itemVersions.map((v) => v.refUID))
    for (const seedUid of seedUids) {
      if (seedsWithLiveVersion.has(seedUid)) continue
      ctx.assembledItems.delete(seedUid)
      ctx.seedUidToModelType.delete(seedUid)
      ctx.droppedSeedUids.add(seedUid)
    }
  }

  for (let i = 0; i < itemVersions.length; i++) {
    const itemVersion = itemVersions[i] as AttestationLike
    const seedUid = itemVersion.refUID
    ctx.versionUidToSeedUid.set(itemVersion.id, seedUid)
    const existingVersions = ctx.versionsBySeedUid.get(seedUid) || []
    ctx.versionsBySeedUid.set(seedUid, [...existingVersions, itemVersion])
  }

  // Each seed's assembled version: the pinned one, else the latest. A pinned seed without that
  // version (not the seed's, revoked, or created after `asOf`) is left out, like a seed whose
  // versions were all revoked.
  const latestVersionUids: string[] = []
  const asOfByVersionUid = new Map<string, number>()
  for (const seedUid of seedUids) {
    const pin = opts.pins?.get(seedUid.toLowerCase())
    if (!pin) continue
    const pinned = pinnedVersion(ctx.versionsBySeedUid.get(seedUid) ?? [], pin)
    if (!pinned) {
      ctx.assembledItems.delete(seedUid)
      ctx.seedUidToModelType.delete(seedUid)
      ctx.versionsBySeedUid.delete(seedUid)
      ctx.droppedSeedUids.add(seedUid)
      continue
    }
    latestVersionUids.push(pinned.id)
    ctx.latestVersionUidsBySeedUid.set(seedUid, pinned.id)
    if (pin.asOf !== undefined) asOfByVersionUid.set(pinned.id, pin.asOf)
  }
  for (const [seedUid, versions] of ctx.versionsBySeedUid.entries()) {
    if (ctx.latestVersionUidsBySeedUid.has(seedUid)) continue
    const sortedVersions = [...versions].sort((a, b) => b.timeCreated - a.timeCreated)
    const latestVersion = sortedVersions[0]
    if (latestVersion) {
      latestVersionUids.push(latestVersion.id)
      ctx.latestVersionUidsBySeedUid.set(seedUid, latestVersion.id)
    }
  }

  if (latestVersionUids.length === 0) return

  const assembledVersionUids = new Set(latestVersionUids)
  const fetchedProperties = opts.properties
    ? opts.properties.filter((property) => assembledVersionUids.has(property.refUID))
    : await dataSource.getPropertiesForVersionUids(latestVersionUids)
  const rawProperties = keepAttestationsFromRefAttester(fetchedProperties, itemVersions).filter((property) => {
    const asOf = asOfByVersionUid.get(property.refUID)
    return asOf === undefined || property.timeCreated <= asOf
  })
  const modelNameOf = (property: AttestationLike) =>
    ctx.seedUidToModelType.get(ctx.versionUidToSeedUid.get(property.refUID) ?? '')
  const itemProperties = withoutRenamedLists(pickLatestPropertyAttestationsByRefAndSchema(rawProperties), modelNameOf)

  for (const property of itemProperties) {
    const seedUid = ctx.versionUidToSeedUid.get(property.refUID)
    if (!seedUid) continue
    const head = ctx.headPropertiesBySeedUid.get(seedUid) ?? []
    head.push(property)
    ctx.headPropertiesBySeedUid.set(seedUid, head)
  }

  for (const property of newestOfEachList(itemProperties, modelNameOf)) {
    await processItemProperty(ctx, property)
  }
}

/** The seed's relation keys still on its item, already under their schema keys (processItemProperty). */
function relationKeysOf(ctx: AssembleContext, seedUid: string, item: Record<string, unknown>): string[] {
  return [...(ctx.relationKeysBySeedUid.get(seedUid) ?? [])].filter((k) => k in item)
}

function resolveRelationPropertiesToUrls(ctx: AssembleContext): void {
  for (const [seedUid, item] of requestedItems(ctx)) {
    const keysToProcess = relationKeysOf(ctx, seedUid, item)

    for (const key of keysToProcess) {
      let value = item[key]
      const coerced = tryCoerceJsonStringArray(value)
      if (coerced !== value && Array.isArray(coerced)) {
        item[key] = coerced
        value = coerced
      }
      const isList = Array.isArray(value)

      if (isList) {
        const uids = value as unknown[]
        const hasRelationUid = uids.some(
          (v) =>
            typeof v === 'string' &&
            !isUnfilledReference(v) &&
            ctx.assembledItems.has(v),
        )
        if (!hasRelationUid) continue

        const urls: string[] = []
        const models: string[] = []
        let resolved = false
        for (const uid of uids) {
          if (typeof uid !== 'string' || isUnfilledReference(uid)) {
            urls.push(String(uid))
            models.push('unknown')
            continue
          }
          const modelForUid = ctx.seedUidToModelType.get(uid) ?? 'unknown'
          if (modelForUid === IMAGE_SCHEMA) {
            urls.push(uid)
            models.push(IMAGE_SCHEMA)
            continue
          }
          const related = ctx.assembledItems.get(uid)
          const txId = (related?.storageTransactionId ??
            related?.storage_transaction_id) as string | undefined
          if (txId && typeof txId === 'string' && txId.trim()) {
            try {
              urls.push(getArweaveUrlForTransaction(txId))
              models.push(modelForUid)
              resolved = true
            } catch {
              urls.push(uid)
              models.push(modelForUid)
            }
          } else {
            urls.push(uid)
            models.push(modelForUid)
          }
        }
        if (resolved) {
          item[key] = urls
          setListElementStorageModels(item, key, models)
        }
      } else if (typeof value === 'string') {
        if (isUnfilledReference(value)) continue
        if (!ctx.assembledItems.has(value)) continue

        const related = ctx.assembledItems.get(value)
        if (ctx.seedUidToModelType.get(value) === IMAGE_SCHEMA) {
          continue
        }
        const txId = (related?.storageTransactionId ?? related?.storage_transaction_id) as
          | string
          | undefined
        if (txId && typeof txId === 'string' && txId.trim()) {
          try {
            item[key] = getArweaveUrlForTransaction(txId)
            setFieldStorageModel(item, key, ctx.seedUidToModelType.get(value) ?? 'unknown')
          } catch {
            // keep original on error
          }
        }
      }
    }
  }
}

function expandRelationProperties(ctx: AssembleContext): void {
  for (const [seedUid, item] of requestedItems(ctx)) {
    const keysToProcess = relationKeysOf(ctx, seedUid, item)

    for (const key of keysToProcess) {
      let value = item[key]
      const coerced = tryCoerceJsonStringArray(value)
      if (coerced !== value && Array.isArray(coerced)) {
        item[key] = coerced
        value = coerced
      }
      const isList = Array.isArray(value)
      const uids = isList ? (value as unknown[]) : [value]

      const expanded: unknown[] = []
      let didExpand = false

      for (const uid of uids) {
        if (typeof uid !== 'string' || isUnfilledReference(uid)) {
          expanded.push(uid)
          continue
        }
        const related = ctx.assembledItems.get(uid)
        if (!related) {
          expanded.push(uid)
          continue
        }
        const txId = (related?.storageTransactionId ?? related?.storage_transaction_id) as
          | string
          | undefined
        const isImage = ctx.seedUidToModelType.get(uid) === IMAGE_SCHEMA

        if (isImage) {
          const clone = { ...related } as Record<string, unknown>
          ensureSeedIdentity(clone, uid)
          clone.schemaName = IMAGE_SCHEMA
          enrichImageSeedClone(clone)
          expanded.push(clone)
          didExpand = true
          continue
        }

        if (txId && typeof txId === 'string' && txId.trim()) {
          expanded.push(uid)
          continue
        }
        const clone = { ...related } as Record<string, unknown>
        ensureSeedIdentity(clone, uid)
        expanded.push(clone)
        didExpand = true
      }

      if (didExpand) {
        item[key] = isList ? expanded : expanded[0]
      }
    }
  }
}

/** A record still being assembled (hydration fills in its data); read-only once returned. */
type AssembledRecord = Omit<SeedRecord, 'data'> & { data: Record<string, unknown> }

function toSeedRecords(ctx: AssembleContext, schemaName?: string): AssembledRecord[] {
  return requestedItems(ctx).map(([seedUid, item]) => {
    const versionUid = ctx.latestVersionUidsBySeedUid.get(seedUid) ?? ''
    if (versionUid) {
      item.versionUid = versionUid
    }
    ensureSeedIdentity(item, seedUid)
    const timeCreated =
      typeof item.timeCreated === 'number' ? item.timeCreated : 0
    const attester =
      typeof item.attester === 'string'
        ? item.attester
        : typeof item.Attester === 'string'
          ? item.Attester
          : undefined
    const readAt = ctx.readAtBySeedUid.get(seedUid)
    return {
      seedUid,
      schemaName: schemaName ?? ctx.seedUidToModelType.get(seedUid) ?? 'unknown',
      attester,
      timeCreated,
      versionUid,
      data: item,
      ...(readAt !== undefined && { readAt }),
    }
  })
}

/**
 * Fetches the records' storage bodies into their `data` in place, and returns each record with
 * `unreadStorage` set to the fields no read gateway returned, or without it when there are none.
 */
async function hydrateRecordStorage<R extends Omit<SeedRecord, 'data'> & { data: Record<string, unknown> }>(
  records: R[],
  dataSource: QueryDataSource,
): Promise<R[]> {
  const unread = await hydrateArweaveRichTextInItems(
    records.map((r) => r.data),
    dataSource.readStorageBody
      ? { readStorageBody: dataSource.readStorageBody.bind(dataSource) }
      : undefined,
  )
  return records.map((record, i) => {
    const { unreadStorage: _, ...rest } = record
    const names = unread[i]!
    return (names.length > 0 ? { ...rest, unreadStorage: names } : rest) as R
  })
}

/**
 * `record` with the bodies in its `unreadStorage` read again: a copy when it had any, the record
 * itself otherwise. A body still unread stays a transaction URL and stays listed. For records read
 * back from the query cache, whose dependencies say nothing about whether a gateway has a body yet.
 */
export async function rehydrateUnreadStorage<R extends SeedRecord>(
  record: R,
  dataSource: QueryDataSource,
): Promise<R> {
  if (!record.unreadStorage?.length) return record
  const copy = { ...record, data: structuredClone(record.data) as Record<string, unknown> }
  const [hydrated] = await hydrateRecordStorage([copy], dataSource)
  return hydrated as unknown as R
}

/**
 * What an assembled record was built from, so a cache can tell when it changed: an attestation
 * created or revoked later that references one of `refUIDs` (a new or revoked Version of the seed
 * or of a seed it relates to, a property of one of their head Versions), is one of `ids` (the
 * seed or a related seed, revoked), or, with `halves`, is a pair half of one of its schemas by or
 * addressed to one of its addresses (a pair read's answer, see pairs.ts).
 */
export type SeedDependencies = {
  refUIDs: string[]
  ids: string[]
  halves?: HalfDependency
}

/** Pair halves an answer depends on: of one of `schemaIds`, attester or recipient in `addresses` (lowercase). */
export type HalfDependency = {
  schemaIds: string[]
  addresses: string[]
}

function dependenciesOf(
  ctx: AssembleContext,
  seedUid: string,
  withRelated: boolean,
): SeedDependencies {
  const related = withRelated ? (ctx.relatedSeedUidsBySeedUid.get(seedUid) ?? []) : []
  const seedUids = [seedUid, ...related]
  const headVersionUids = seedUids
    .map((uid) => ctx.latestVersionUidsBySeedUid.get(uid))
    .filter((uid): uid is string => !!uid)
  return { refUIDs: [...seedUids, ...headVersionUids], ids: seedUids }
}

export type AssembleRequest = {
  /** The schema name every record gets. Default: each seed's own (its first schema name). */
  schemaName?: string
  /** Versions of the seeds already fetched with `includeRevoked: true` (see getSeed). */
  versions?: AttestationLike[]
  /**
   * Versions to assemble instead of the latest, by seed UID. Applies to `seeds` only: related
   * seeds are always assembled at their latest version.
   */
  pins?: ReadonlyMap<string, VersionPin>
  /**
   * Properties of every live Version of `seeds`, already fetched (see assembleSeedChangelogs), so
   * they aren't read again. Applies to `seeds` only, like `pins`.
   */
  properties?: readonly AttestationLike[]
  /**
   * The local time, in unix seconds, before the caller's first EAS request for these records
   * (see `SeedRecord.readAt`). Default: now. Ignored unless the data source is remote.
   */
  readAt?: number
}

/**
 * Like assembleSeeds, plus each record's dependencies by seedUid (see SeedDependencies).
 */
export async function assembleSeedsWithDependencies(
  schemaName: string,
  seeds: AttestationLike[],
  options?: AssembleOptions,
  dataSource: QueryDataSource = getRemoteQueryDataSource(),
  /**
   * Versions of `seeds` already fetched with `includeRevoked: true` (see getSeed), and when the
   * caller started reading (see AssembleRequest.readAt).
   */
  prefetched?: { versions?: AttestationLike[]; readAt?: number },
): Promise<{ records: SeedRecord[]; dependencies: Map<string, SeedDependencies> }> {
  return assembleSeedRecords(seeds, options, dataSource, {
    schemaName,
    versions: prefetched?.versions,
    readAt: prefetched?.readAt,
  })
}

/**
 * Records for `seeds`, in order, which may be of different schemas, with each record's
 * dependencies by seedUid. One set of requests for all of them: seeds and versions, properties,
 * related seeds and their versions, related properties, then storage bodies. With
 * `relations: 'uids'` it stops after properties (storage bodies are still read): relation values
 * stay seed UIDs and a record depends only on its seed and head version.
 */
export async function assembleSeedRecords(
  seeds: AttestationLike[],
  options: AssembleOptions | undefined,
  dataSource: QueryDataSource,
  request: AssembleRequest = {},
): Promise<{
  records: SeedRecord[]
  dependencies: Map<string, SeedDependencies>
  /** By seedUid: the property attestations each record was assembled from. */
  properties: Map<string, AttestationLike[]>
}> {
  const relations = relationsModeOf(options)
  const hydrateStorage = options?.hydrateStorage !== false

  const ctx = createAssembleContext()
  const pins = request.pins && activePins(request.pins)
  // Before any request below. A local database doesn't say when its rows left the indexer.
  const readAt = dataSource.kind === 'remote' ? (request.readAt ?? nowSeconds()) : undefined
  for (const seed of seeds) {
    if (!seed) continue
    ctx.requestedSeedUids.add(seed.id)
    if (readAt !== undefined) ctx.readAtBySeedUid.set(seed.id, readAtOf(readAt, pins?.get(seed.id.toLowerCase())))
  }

  await processSeeds(ctx, seeds, dataSource, {
    dropUnpublishedSeeds: true,
    versions: request.versions,
    pins,
    properties: request.properties,
  })

  const relatedSeedUidsArray = Array.from(ctx.relatedSeedUids).filter(
    (uid) => !ctx.assembledItems.has(uid) && !ctx.droppedSeedUids.has(uid),
  )
  if (relations !== 'uids' && relatedSeedUidsArray.length > 0) {
    // Their versions only need the UIDs, so they are fetched alongside the seeds. Versions of a
    // related seed that isn't returned (revoked, or not found) are ignored by processSeeds.
    const [relatedSeeds, relatedVersions] = await Promise.all([
      dataSource.getSeedsByUids(relatedSeedUidsArray),
      dataSource.getVersionsForSeeds(relatedSeedUidsArray, { includeRevoked: true }),
    ])
    await processSeeds(ctx, relatedSeeds, dataSource, { versions: relatedVersions })
  }

  if (relations === 'expand') {
    resolveRelationPropertiesToUrls(ctx)
    expandRelationProperties(ctx)
  }

  const assembled = toSeedRecords(ctx, request.schemaName)
  const records = hydrateStorage ? await hydrateRecordStorage(assembled, dataSource) : assembled

  const withRelated = relations !== 'uids'
  const dependencies = new Map(
    records.map((record) => [record.seedUid, dependenciesOf(ctx, record.seedUid, withRelated)]),
  )
  const properties = new Map(
    records.map((record) => [record.seedUid, ctx.headPropertiesBySeedUid.get(record.seedUid) ?? []]),
  )
  return { records, dependencies, properties }
}

/**
 * Assemble canonical SeedRecords from Seed attestations (latest Version + canonical properties).
 * Uses per-call state (safe for concurrent requests).
 */
export async function assembleSeeds(
  schemaName: string,
  seeds: AttestationLike[],
  options?: AssembleOptions,
  dataSource: QueryDataSource = getRemoteQueryDataSource(),
): Promise<SeedRecord[]> {
  return (await assembleSeedsWithDependencies(schemaName, seeds, options, dataSource)).records
}
