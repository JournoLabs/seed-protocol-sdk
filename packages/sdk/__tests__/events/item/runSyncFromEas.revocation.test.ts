import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { and, eq } from 'drizzle-orm'
import type { MetadataType, SeedType, VersionsType } from '@/seedSchema'
import {
  setupTestEnvironment,
  teardownTestEnvironment,
  SETUP_HOOK_TIMEOUT_MS,
} from '../../test-utils/client-init'

/**
 * Fake EAS: an in-memory attestation store. The sync-facing helpers filter it the way the
 * GraphQL queries do (seeds by schema or id, versions by seed refUID, properties by version refUID).
 */
type FakeAttestation = {
  id: string
  schemaId: string
  refUID: string
  attester: string
  timeCreated: number
  revoked: boolean
  revocationTime: number
  decodedDataJson: string
  schema: { schemaNames: { name: string }[] }
}

const fakeEas = vi.hoisted(() => ({
  modelSchema: null as { id: string; schema: string } | null,
  seeds: [] as FakeAttestation[],
  versions: [] as FakeAttestation[],
  properties: [] as FakeAttestation[],
  /** `where` of every raw `easClient.request` (the related-seed fetch), by operation name. */
  rawRequests: [] as { operation: string; where: Record<string, any> }[],
}))

const filterFake = (where: Record<string, any>, list: FakeAttestation[]) => {
  const ids: string[] | undefined = where?.id?.in
  const refUIDs: string[] | undefined = where?.refUID?.in
  const liveOnly = JSON.stringify(where ?? {}).includes(
    '"revoked":{"equals":false}',
  )
  return list.filter(
    (a) =>
      (!ids || ids.includes(a.id)) &&
      (!refUIDs || refUIDs.includes(a.refUID)) &&
      (!liveOnly || !a.revoked),
  )
}

/** The related-seed fetch queries the EAS client directly; installed with a spy after client init. */
const fakeEasClient = {
  request: async (document: any, variables: { where: Record<string, any> }) => {
    const operation = document.definitions.find(
      (d: any) => d.kind === 'OperationDefinition',
    )?.name?.value as string
    fakeEas.rawRequests.push({ operation, where: variables.where })
    if (operation === 'GetSeeds')
      return { itemSeeds: filterFake(variables.where, fakeEas.seeds) }
    if (operation === 'GetVersions')
      return {
        itemVersions: filterFake(variables.where, fakeEas.versions),
      }
    if (operation === 'GetProperties')
      return {
        itemProperties: filterFake(variables.where, fakeEas.properties),
      }
    // Related seeds' model names come from their schema's definition (ADR 0035).
    if (operation === 'GetSchemas') {
      const ids: string[] = variables.where?.id?.in ?? []
      const schema = fakeEas.modelSchema?.schema
      return {
        schemas: ids
          .filter((id) => schema && id === OTHER_MODEL_SCHEMA_UID)
          .map((id) => ({ id, schema })),
      }
    }
    throw new Error(`Unexpected EAS request ${operation}`)
  },
}

// `@/eas` re-exports `@seedprotocol/eas` plus `getModelSchemasFromEas`, so the mock is built from
// the package. (Mocking these modules with importOriginal made this file hang while loading.)
vi.mock('@/eas', async () => {
  const actual = await import('@seedprotocol/eas')
  return {
    ...actual,
    getModelSchemasFromEas: async () =>
      fakeEas.modelSchema ? [fakeEas.modelSchema] : [],
    getSeedsFromSchemaUids: async ({
      schemaUids,
      excludeRevoked = true,
    }: {
      schemaUids: string[]
      excludeRevoked?: boolean
    }) =>
      fakeEas.seeds.filter(
        (s) =>
          schemaUids.includes(s.schemaId) && (!excludeRevoked || !s.revoked),
      ),
    getItemVersionsFromEas: async ({
      seedUids,
      excludeRevoked = true,
    }: {
      seedUids: string[]
      excludeRevoked?: boolean
    }) =>
      fakeEas.versions.filter(
        (v) => seedUids.includes(v.refUID) && (!excludeRevoked || !v.revoked),
      ),
    getItemPropertiesFromEas: async ({
      versionUids,
      excludeRevoked = true,
    }: {
      versionUids: string[]
      excludeRevoked?: boolean
    }) =>
      fakeEas.properties.filter(
        (p) =>
          versionUids.includes(p.refUID) && (!excludeRevoked || !p.revoked),
      ),
  }
})

// Keep the post-sync file download from reaching the network.
vi.mock('@/events/files/download', () => ({
  downloadAllFilesBinaryRequestHandler: async () => {},
  downloadTransactionIdWithDedupe: async () => false,
  scheduleBulkFilesDownloadFromEasSync: () => {},
}))

const attester = '0x1234567890123456789012345678901234567890'
const uid = (byte: string) => '0x' + byte.repeat(32)
const TITLE_SCHEMA_UID = uid('5c')
const AUTHOR_SCHEMA_UID = uid('5d')
const EDITOR_SCHEMA_UID = uid('5e')
/**
 * Related seeds use a schema the main sync doesn't query, so only the related fetch finds them: the
 * UID Seed registers the model's definition under (set in beforeAll), which the fake main sync's
 * `modelSchema` id isn't.
 */
let OTHER_MODEL_SCHEMA_UID = ''

describe.sequential('runSyncFromEas: revocations', () => {
  let modelName = ''

  const attestation = (
    id: string,
    refUID: string,
    schemaId: string,
    timeCreated: number,
    revocationTime = 0,
  ): FakeAttestation => ({
    id,
    schemaId,
    refUID,
    attester,
    timeCreated,
    revoked: revocationTime > 0,
    revocationTime,
    decodedDataJson: '',
    schema: { schemaNames: [{ name: modelName }] },
  })

  beforeAll(async () => {
    await setupTestEnvironment({
      testFileUrl: import.meta.url,
      timeout: SETUP_HOOK_TIMEOUT_MS,
    })
    const { BaseEasClient } = await import('@seedprotocol/eas')
    vi.spyOn(BaseEasClient, 'getEasClient').mockReturnValue(fakeEasClient as any)

    // Sync only follows EAS schemas that map to a local model; use whichever one exists.
    const { getModelSchemas } = await import('@/db/read/getModelSchemas')
    const { schemaStringToModelRecord } = await getModelSchemas()
    const schemaString = [...schemaStringToModelRecord.keys()][0]
    if (!schemaString) throw new Error('No local model schema to sync against')
    modelName = schemaString.replace(/^bytes32 /, '')
    fakeEas.modelSchema = { id: uid('5a'), schema: schemaString }
    const { seedSchemaUid } = await import('@seedprotocol/eas')
    OTHER_MODEL_SCHEMA_UID = seedSchemaUid(schemaString)
  }, SETUP_HOOK_TIMEOUT_MS)

  afterAll(async () => {
    vi.restoreAllMocks()
    await teardownTestEnvironment()
  })

  const property = (
    id: string,
    versionUid: string,
    schemaId: string,
    name: string,
    value: string,
    timeCreated: number,
    revocationTime = 0,
  ): FakeAttestation => ({
    ...attestation(id, versionUid, schemaId, timeCreated, revocationTime),
    decodedDataJson: JSON.stringify([
      {
        value: {
          name,
          value,
          type: name.endsWith('_id') ? 'bytes32' : 'string',
        },
      },
    ]),
  })

  const metadataRows = async (versionUid: string): Promise<MetadataType[]> => {
    const { BaseDb } = await import('@/db/Db/BaseDb')
    const { metadata } = await import('@/seedSchema')
    return BaseDb.getAppDb()
      .select()
      .from(metadata)
      .where(eq(metadata.versionUid, versionUid))
  }

  const relatedSeedRequests = () =>
    fakeEas.rawRequests
      .filter((r) => r.operation === 'GetSeeds')
      .map((r) => r.where?.id?.in as string[])

  const seedRow = async (seedUid: string): Promise<SeedType | undefined> => {
    const { BaseDb } = await import('@/db/Db/BaseDb')
    const { seeds } = await import('@/seedSchema')
    const rows: SeedType[] = await BaseDb.getAppDb()
      .select()
      .from(seeds)
      .where(eq(seeds.uid, seedUid))
    return rows[0]
  }

  it("records a seed's EAS revocationTime (seconds) as revokedAt, for new and already-stored seeds", async () => {
    const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
    const modelSchemaUid = fakeEas.modelSchema!.id
    const newRevoked = uid('c1')
    const storedLive = uid('c2')

    // Run 1: one seed arrives already revoked, another arrives live.
    fakeEas.seeds = [
      attestation(newRevoked, uid('00'), modelSchemaUid, 1_000, 1_700_000_000),
      attestation(storedLive, uid('00'), modelSchemaUid, 1_001),
    ]
    fakeEas.versions = []
    fakeEas.properties = []
    await runSyncFromEas({ addresses: [attester] })

    expect((await seedRow(newRevoked))?.revokedAt).toBe(1_700_000_000)
    expect((await seedRow(storedLive))?.revokedAt ?? null).toBeNull()

    // Run 2: the stored seed was revoked on EAS since.
    fakeEas.seeds = [
      fakeEas.seeds[0]!,
      attestation(storedLive, uid('00'), modelSchemaUid, 1_001, 1_700_000_500),
    ]
    await runSyncFromEas({ addresses: [attester] })

    expect((await seedRow(storedLive))?.revokedAt).toBe(1_700_000_500)
  })

  it("replaces a local unpublish stamp on a seed with EAS's revocationTime once EAS reports one", async () => {
    const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
    const { updateSeedRevokedAt } = await import('@/db/write/updateSeedRevokedAt')
    const modelSchemaUid = fakeEas.modelSchema!.id
    const seed = uid('c8')

    fakeEas.seeds = [attestation(seed, uid('00'), modelSchemaUid, 1_300)]
    fakeEas.versions = []
    fakeEas.properties = []
    await runSyncFromEas({ addresses: [attester] })

    await updateSeedRevokedAt({
      seedLocalId: (await seedRow(seed))!.localId!,
      revokedAt: 1_700_000_900,
    })

    // EAS's index hasn't caught up with the revoke yet: the local stamp stays.
    await runSyncFromEas({ addresses: [attester] })
    expect((await seedRow(seed))?.revokedAt).toBe(1_700_000_900)

    fakeEas.seeds = [attestation(seed, uid('00'), modelSchemaUid, 1_300, 1_700_000_907)]
    await runSyncFromEas({ addresses: [attester] })
    expect((await seedRow(seed))?.revokedAt).toBe(1_700_000_907)
  })

  describe.sequential('seeds.attestation_raw', () => {
    const quotedSeed = (id: string, decodedDataJson: string): FakeAttestation => ({
      ...attestation(id, uid('00'), fakeEas.modelSchema!.id, 1_500),
      decodedDataJson,
    })

    it("stores a seed attestation containing ' as the same, valid JSON", async () => {
      const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
      const seed = quotedSeed(uid('1a'), JSON.stringify([{ value: { name: 'note', value: "it's" } }]))
      fakeEas.seeds = [seed]
      fakeEas.versions = []
      fakeEas.properties = []
      await runSyncFromEas({ addresses: [attester] })

      const raw = (await seedRow(seed.id))!.attestationRaw!
      expect(raw).toBe(JSON.stringify(seed))
      expect(JSON.parse(raw)).toEqual(seed)
    })

  })

  const versionRow = async (versionUid: string): Promise<VersionsType | undefined> => {
    const { BaseDb } = await import('@/db/Db/BaseDb')
    const { versions } = await import('@/seedSchema')
    const rows: VersionsType[] = await BaseDb.getAppDb()
      .select()
      .from(versions)
      .where(eq(versions.uid, versionUid))
    return rows[0]
  }

  it("records a version's EAS revocationTime (seconds) as revokedAt, for new and already-stored versions", async () => {
    const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
    const modelSchemaUid = fakeEas.modelSchema!.id
    const seed = uid('c3')
    const newRevoked = uid('c4')
    const storedLive = uid('c5')

    fakeEas.seeds = [attestation(seed, uid('00'), modelSchemaUid, 1_100)]
    fakeEas.versions = [
      attestation(newRevoked, seed, uid('5b'), 1_101, 1_700_000_600),
      attestation(storedLive, seed, uid('5b'), 1_102),
    ]
    fakeEas.properties = []
    await runSyncFromEas({ addresses: [attester] })

    expect((await versionRow(newRevoked))?.revokedAt).toBe(1_700_000_600)
    expect((await versionRow(storedLive))?.revokedAt ?? null).toBeNull()

    fakeEas.versions = [
      fakeEas.versions[0]!,
      attestation(storedLive, seed, uid('5b'), 1_102, 1_700_000_700),
    ]
    await runSyncFromEas({ addresses: [attester] })

    expect((await versionRow(storedLive))?.revokedAt).toBe(1_700_000_700)
  })

  it("local unpublish stamps the seed's versions; sync keeps the stamp until EAS reports a revocation time", async () => {
    const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
    const { updateSeedRevokedAt } = await import('@/db/write/updateSeedRevokedAt')
    const modelSchemaUid = fakeEas.modelSchema!.id
    const seed = uid('c6')
    const version = uid('c7')

    fakeEas.seeds = [attestation(seed, uid('00'), modelSchemaUid, 1_200)]
    fakeEas.versions = [attestation(version, seed, uid('5b'), 1_201)]
    fakeEas.properties = []
    await runSyncFromEas({ addresses: [attester] })

    await updateSeedRevokedAt({
      seedLocalId: (await seedRow(seed))!.localId!,
      revokedAt: 1_700_000_800,
      versionUids: [version],
    })
    expect((await versionRow(version))?.revokedAt).toBe(1_700_000_800)

    // EAS's index hasn't caught up with the revoke yet: the local stamp stays.
    await runSyncFromEas({ addresses: [attester] })
    expect((await versionRow(version))?.revokedAt).toBe(1_700_000_800)

    fakeEas.versions = [attestation(version, seed, uid('5b'), 1_201, 1_700_000_805)]
    await runSyncFromEas({ addresses: [attester] })
    expect((await versionRow(version))?.revokedAt).toBe(1_700_000_805)
  })

  it("local unpublish stamps the seed's property rows; sync keeps the stamp until EAS reports a revocation time", async () => {
    const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
    const { updateSeedRevokedAt } = await import('@/db/write/updateSeedRevokedAt')
    const modelSchemaUid = fakeEas.modelSchema!.id
    const seed = uid('c9')
    const version = uid('ca')
    const title = uid('cb')

    fakeEas.seeds = [attestation(seed, uid('00'), modelSchemaUid, 1_400)]
    fakeEas.versions = [attestation(version, seed, uid('5b'), 1_401)]
    fakeEas.properties = [
      property(title, version, TITLE_SCHEMA_UID, 'title', 'stamped', 1_402),
    ]
    await runSyncFromEas({ addresses: [attester] })

    const titleRevokedAt = async () =>
      (await metadataRows(version)).find((r) => r.uid === title)?.revokedAt ?? null

    await updateSeedRevokedAt({
      seedLocalId: (await seedRow(seed))!.localId!,
      revokedAt: 1_700_001_000,
      metadataUids: [title],
    })
    expect(await titleRevokedAt()).toBe(1_700_001_000)

    // EAS's index hasn't caught up with the revoke yet: the local stamp stays.
    await runSyncFromEas({ addresses: [attester] })
    expect(await titleRevokedAt()).toBe(1_700_001_000)

    fakeEas.properties = [
      property(title, version, TITLE_SCHEMA_UID, 'title', 'stamped', 1_402, 1_700_001_009),
    ]
    await runSyncFromEas({ addresses: [attester] })
    expect(await titleRevokedAt()).toBe(1_700_001_009)
  })

  it('skips the related-seed request when no synced property relates to another seed', async () => {
    const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
    const modelSchemaUid = fakeEas.modelSchema!.id
    const seed = uid('d1')
    const version = uid('d2')

    fakeEas.seeds = [attestation(seed, uid('00'), modelSchemaUid, 2_000)]
    fakeEas.versions = [attestation(version, seed, uid('5b'), 2_001)]
    fakeEas.properties = [
      property(uid('d3'), version, TITLE_SCHEMA_UID, 'title', 'plain', 2_002),
    ]
    fakeEas.rawRequests = []
    await runSyncFromEas({ addresses: [attester] })

    expect(relatedSeedRequests()).toEqual([])
  })

  it('syncs relation targets like the main sync: revoked attestations are fetched and resolved canonically', async () => {
    const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
    const modelSchemaUid = fakeEas.modelSchema!.id
    const seed = uid('e1')
    const version = uid('e2')
    // Unpublished related seed: seed, version and property attestations all revoked.
    const revokedRelated = uid('e3')
    const revokedRelatedVersion = uid('e4')
    const revokedRelatedTitle = uid('e5')
    // Live related seed whose newest title attestation was revoked.
    const liveRelated = uid('f1')
    const liveRelatedVersion = uid('f2')
    const liveRelatedOldTitle = uid('f3')
    const liveRelatedNewTitle = uid('f4')

    fakeEas.seeds = [
      attestation(seed, uid('00'), modelSchemaUid, 3_000),
      attestation(
        revokedRelated,
        uid('00'),
        OTHER_MODEL_SCHEMA_UID,
        3_010,
        1_700_002_000,
      ),
      attestation(liveRelated, uid('00'), OTHER_MODEL_SCHEMA_UID, 3_020),
    ]
    fakeEas.versions = [
      attestation(version, seed, uid('5b'), 3_001),
      attestation(
        revokedRelatedVersion,
        revokedRelated,
        uid('5b'),
        3_011,
        1_700_002_000,
      ),
      attestation(liveRelatedVersion, liveRelated, uid('5b'), 3_021),
    ]
    fakeEas.properties = [
      property(
        uid('e6'),
        version,
        AUTHOR_SCHEMA_UID,
        'author_id',
        revokedRelated,
        3_002,
      ),
      property(
        uid('e7'),
        version,
        EDITOR_SCHEMA_UID,
        'editor_id',
        liveRelated,
        3_003,
      ),
      property(
        revokedRelatedTitle,
        revokedRelatedVersion,
        TITLE_SCHEMA_UID,
        'title',
        'gone',
        3_012,
        1_700_002_000,
      ),
      property(
        liveRelatedOldTitle,
        liveRelatedVersion,
        TITLE_SCHEMA_UID,
        'title',
        'live',
        3_022,
      ),
      property(
        liveRelatedNewTitle,
        liveRelatedVersion,
        TITLE_SCHEMA_UID,
        'title',
        'revoked',
        3_023,
        1_700_002_100,
      ),
    ]
    fakeEas.rawRequests = []
    await runSyncFromEas({ addresses: [attester] })

    // Related seeds are fetched by id without a revoked filter, like the main sync.
    expect(relatedSeedRequests().map((uids) => [...uids].sort())).toEqual([
      [liveRelated, revokedRelated].sort(),
    ])
    expect(
      fakeEas.rawRequests.every(
        (r) => !JSON.stringify(r.where).includes('revoked'),
      ),
    ).toBe(true)

    expect((await seedRow(revokedRelated))?.revokedAt).toBe(1_700_002_000)
    expect((await seedRow(liveRelated))?.revokedAt ?? null).toBeNull()

    // All revoked: the newest is kept, like an unpublished seed synced in its own right.
    expect(
      (await metadataRows(revokedRelatedVersion)).map((r) => [
        r.uid,
        r.propertyValue,
      ]),
    ).toEqual([[revokedRelatedTitle, 'gone']])
    // Newest revoked, older live: the live one is canonical.
    expect(
      (await metadataRows(liveRelatedVersion)).map((r) => [
        r.uid,
        r.propertyValue,
      ]),
    ).toEqual([[liveRelatedOldTitle, 'live']])
  })

  // Uses the relation scenario the previous test left in the fake EAS store.
  it('refetches related seeds of already-stored relation properties on a later run', async () => {
    const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')

    fakeEas.rawRequests = []
    await runSyncFromEas({ addresses: [attester] })

    expect(relatedSeedRequests().map((uids) => [...uids].sort())).toEqual([
      [uid('e3'), uid('f1')].sort(),
    ])
  })

  it("does not carry an earlier run's related seed UIDs into the next run", async () => {
    const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
    const modelSchemaUid = fakeEas.modelSchema!.id
    const seed = uid('d1')
    const version = uid('d2')

    // Nothing in this run relates to another seed.
    fakeEas.seeds = [attestation(seed, uid('00'), modelSchemaUid, 2_000)]
    fakeEas.versions = [attestation(version, seed, uid('5b'), 2_001)]
    fakeEas.properties = [
      property(uid('d3'), version, TITLE_SCHEMA_UID, 'title', 'plain', 2_002),
    ]
    fakeEas.rawRequests = []
    await runSyncFromEas({ addresses: [attester] })

    expect(relatedSeedRequests()).toEqual([])
  })

  // A relation property and a model can share a schema UID (`bytes32 author`, ADR 0008 §3); only a
  // seed has refUID zero. A relation value naming such a property isn't a seed to store.
  it('does not store a relation target that is a property under a model schema', async () => {
    const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
    const modelSchemaUid = fakeEas.modelSchema!.id
    // UIDs differ from the other sync test files: files run in one browser worker share its DB.
    const seed = uid('ab')
    const version = uid('ac')
    const otherVersion = uid('ad')
    const propertyTarget = uid('ae')

    fakeEas.seeds = [
      attestation(seed, uid('00'), modelSchemaUid, 4_000),
      // What the indexer returns for that UID: a property attestation, refUID its Version.
      attestation(propertyTarget, otherVersion, OTHER_MODEL_SCHEMA_UID, 4_010),
    ]
    fakeEas.versions = [attestation(version, seed, uid('5b'), 4_001)]
    fakeEas.properties = [
      property(uid('af'), version, AUTHOR_SCHEMA_UID, 'author_id', propertyTarget, 4_002),
    ]
    fakeEas.rawRequests = []
    await runSyncFromEas({ addresses: [attester] })

    expect(relatedSeedRequests()).toEqual([[propertyTarget]])
    expect(await seedRow(propertyTarget)).toBeUndefined()
  })

  // ADR 0021: the newest row wins, revoked or not. On a live seed a revoked newest row is a
  // retraction (no value), and an earlier version's value doesn't show through it.
  describe.sequential('readers take the newest row, revoked or not', () => {
    const seed = uid('71')
    const oldVersion = uid('72')
    const newVersion = uid('73')
    const oldTitle = uid('74')
    const newTitle = uid('75')

    const sync = async (oldTitleRevokedAt = 0) => {
      const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
      fakeEas.seeds = [attestation(seed, uid('00'), fakeEas.modelSchema!.id, 7_000)]
      fakeEas.versions = [
        attestation(oldVersion, seed, uid('5b'), 7_001),
        attestation(newVersion, seed, uid('5b'), 7_010),
      ]
      fakeEas.properties = [
        property(oldTitle, oldVersion, TITLE_SCHEMA_UID, 'title', 'old', 7_002, oldTitleRevokedAt),
        // Every title attestation on the newer version is revoked: kept for its last value.
        property(newTitle, newVersion, TITLE_SCHEMA_UID, 'title', 'gone', 7_011, 1_700_007_000),
      ]
      await runSyncFromEas({ addresses: [attester] })
    }

    const readTitles = async () => {
      const { getItemProperties } = await import('@/db/read/getItemProperties')
      const { currentPropertyRow } = await import('@/db/read/currentPropertyRow')
      const { getMetadataLatest } = await import('@/db/read/subqueries/metadataLatest')
      const { BaseDb } = await import('@/db/Db/BaseDb')
      const seedLocalId = (await seedRow(seed))!.localId!
      const properties = await getItemProperties({ seedUid: seed })
      const latest = getMetadataLatest({ seedLocalId, seedUid: seed })
      const latestRows = await BaseDb.getAppDb()
        .with(latest)
        .select()
        .from(latest)
        .where(and(eq(latest.rowNum, 1), eq(latest.propertyName, 'title')))
      return {
        getItemProperties: properties.find((p) => p.propertyName === 'title')?.propertyValue,
        currentPropertyRow: (await currentPropertyRow({ seedUid: seed }, { propertyName: 'title' }))
          ?.propertyValue,
        metadataLatest: latestRows.map((r: { propertyValue: string | null }) => r.propertyValue),
      }
    }

    it('reads no value when the newer version\'s property is fully revoked, over the older version\'s', async () => {
      await sync()
      expect(await readTitles()).toEqual({
        getItemProperties: '',
        currentPropertyRow: null,
        metadataLatest: [null],
      })
    })

    // ADR 0021: on a live seed, a property with no live attestation left is retracted
    it('reads no value once no live row is left', async () => {
      await sync(1_700_007_100)
      expect(await readTitles()).toEqual({
        getItemProperties: '',
        currentPropertyRow: null,
        metadataLatest: [null],
      })
    })

    it('orders rows in JS the same way (compareMetadataRowsLatestFirst)', async () => {
      const { compareMetadataRowsLatestFirst, pickLatestMetadataRowPerProperty } = await import(
        '@/helpers/compareMetadataRowsLatestFirst'
      )
      const rows = [
        { localId: 'a', attestationCreatedAt: 3, revokedAt: 1_700_000_000 },
        { localId: 'b', attestationCreatedAt: 1, revokedAt: null },
        { localId: 'c', createdAt: 2 },
        { localId: 'd', attestationCreatedAt: 4, revokedAt: 1_700_000_001 },
      ]
      expect(rows.sort(compareMetadataRowsLatestFirst).map((r) => r.localId)).toEqual([
        'd',
        'a',
        'c',
        'b',
      ])
      expect(
        pickLatestMetadataRowPerProperty([
          { propertyName: 'title', localId: 'new', attestationCreatedAt: 9, revokedAt: 1 },
          { propertyName: 'title', localId: 'old', attestationCreatedAt: 1, revokedAt: null },
          { propertyName: 'body', localId: 'gone', attestationCreatedAt: 9, revokedAt: 1 },
        ]).map((r) => r.localId),
      ).toEqual(['new', 'gone'])
    })
  })

  describe.sequential('property revocations reach stored metadata', () => {
    const seed = uid('91')
    const version = uid('92')
    const olderTitle = uid('93')
    const newerTitle = uid('94')

    const titles = () =>
      metadataRows(version).then((rows) =>
        rows
          .map((r) => [r.uid, r.propertyValue, r.revokedAt ?? null])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      )

    const readTitle = async () => {
      const { getItemProperties } = await import('@/db/read/getItemProperties')
      const properties = await getItemProperties({ seedUid: seed })
      return properties.find((p) => p.propertyName === 'title')?.propertyValue
    }

    const sync = async (titleAttestations: FakeAttestation[]) => {
      const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
      fakeEas.seeds = [
        attestation(seed, uid('00'), fakeEas.modelSchema!.id, 4_000),
      ]
      fakeEas.versions = [attestation(version, seed, uid('5b'), 4_001)]
      fakeEas.properties = titleAttestations
      await runSyncFromEas({ addresses: [attester] })
    }

    it('stores the newest live attestation', async () => {
      await sync([
        property(
          olderTitle,
          version,
          TITLE_SCHEMA_UID,
          'title',
          'older',
          4_002,
        ),
        property(
          newerTitle,
          version,
          TITLE_SCHEMA_UID,
          'title',
          'newer',
          4_003,
        ),
      ])
      expect(await titles()).toEqual([[newerTitle, 'newer', null]])
      expect(await readTitle()).toBe('newer')
    })

    it('falls back to the older live attestation once the stored one is revoked', async () => {
      await sync([
        property(
          olderTitle,
          version,
          TITLE_SCHEMA_UID,
          'title',
          'older',
          4_002,
        ),
        property(
          newerTitle,
          version,
          TITLE_SCHEMA_UID,
          'title',
          'newer',
          4_003,
          1_700_003_000,
        ),
      ])
      expect(await titles()).toEqual([[olderTitle, 'older', null]])
      expect(await readTitle()).toBe('older')
    })

    it('keeps the newest revoked attestation, marked revoked and with no value, once all are revoked', async () => {
      await sync([
        property(
          olderTitle,
          version,
          TITLE_SCHEMA_UID,
          'title',
          'older',
          4_002,
          1_700_003_100,
        ),
        property(
          newerTitle,
          version,
          TITLE_SCHEMA_UID,
          'title',
          'newer',
          4_003,
          1_700_003_000,
        ),
      ])
      // The seed is live, so the property is retracted: kept revoked, with no value (ADR 0021)
      expect(await titles()).toEqual([[newerTitle, null, 1_700_003_000]])
      expect(await readTitle()).toBe('')
    })

    it('replaces the stored attestation with a newer live one', async () => {
      const newestTitle = uid('95')
      await sync([
        property(
          olderTitle,
          version,
          TITLE_SCHEMA_UID,
          'title',
          'older',
          4_002,
          1_700_003_100,
        ),
        property(
          newerTitle,
          version,
          TITLE_SCHEMA_UID,
          'title',
          'newer',
          4_003,
          1_700_003_000,
        ),
        property(
          newestTitle,
          version,
          TITLE_SCHEMA_UID,
          'title',
          'newest',
          4_004,
        ),
      ])
      expect(await titles()).toEqual([[newestTitle, 'newest', null]])
      expect(await readTitle()).toBe('newest')
    })

    it('marks a stored live attestation revoked in place when it is revoked', async () => {
      const onlySeed = uid('a6')
      const onlyVersion = uid('a7')
      const onlyTitle = uid('a8')
      const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
      fakeEas.seeds = [
        attestation(onlySeed, uid('00'), fakeEas.modelSchema!.id, 5_000),
      ]
      fakeEas.versions = [attestation(onlyVersion, onlySeed, uid('5b'), 5_001)]
      fakeEas.properties = [
        property(
          onlyTitle,
          onlyVersion,
          TITLE_SCHEMA_UID,
          'title',
          'only',
          5_002,
        ),
      ]
      await runSyncFromEas({ addresses: [attester] })
      const [before] = await metadataRows(onlyVersion)

      fakeEas.properties = [
        property(
          onlyTitle,
          onlyVersion,
          TITLE_SCHEMA_UID,
          'title',
          'only',
          5_002,
          1_700_004_000,
        ),
      ]
      await runSyncFromEas({ addresses: [attester] })

      const after = await metadataRows(onlyVersion)
      expect(after.map((r) => [r.localId, r.uid, r.revokedAt])).toEqual([
        [before!.localId, onlyTitle, 1_700_004_000],
      ])
    })

    it('local unpublish marks the revoked property rows; a later sync takes EAS revocation time', async () => {
      const { runSyncFromEas } = await import('@/events/item/syncDbWithEas')
      const { updateSeedRevokedAt } =
        await import('@/db/write/updateSeedRevokedAt')
      const localSeed = uid('b6')
      const localVersion = uid('b7')
      const localTitle = uid('b8')
      fakeEas.seeds = [
        attestation(localSeed, uid('00'), fakeEas.modelSchema!.id, 6_000),
      ]
      fakeEas.versions = [
        attestation(localVersion, localSeed, uid('5b'), 6_001),
      ]
      fakeEas.properties = [
        property(
          localTitle,
          localVersion,
          TITLE_SCHEMA_UID,
          'title',
          'mine',
          6_002,
        ),
      ]
      await runSyncFromEas({ addresses: [attester] })

      const seedLocalId = (await seedRow(localSeed))!.localId!
      await updateSeedRevokedAt({
        seedLocalId,
        revokedAt: 1_700_005_000,
        metadataUids: [localTitle],
      })
      expect(
        (await metadataRows(localVersion)).map((r) => r.revokedAt),
      ).toEqual([1_700_005_000])

      fakeEas.properties = [
        property(
          localTitle,
          localVersion,
          TITLE_SCHEMA_UID,
          'title',
          'mine',
          6_002,
          1_700_005_007,
        ),
      ]
      await runSyncFromEas({ addresses: [attester] })
      expect(
        (await metadataRows(localVersion)).map((r) => r.revokedAt),
      ).toEqual([1_700_005_007])
    })
  })
})
