import { and, desc, eq, inArray, isNotNull, isNull, like, or } from 'drizzle-orm'
import type {
  AttestationLike,
  QueryDataSource,
  SeedListFilter,
  SeedListNames,
} from '@seedprotocol/query'
import { parseArweaveTransactionLink } from '@seedprotocol/arweave'
import { easName, isValidEasAttestationUid, seedSchemaUid } from '@seedprotocol/eas'
import { BaseDb } from '@/db/Db/BaseDb'
import { getMetadata } from '@/db/read/getMetadata'
import { BaseFileManager } from '@/helpers/FileManager/BaseFileManager'
import { resolveHtmlStorageSeedLocalId } from '@/helpers/readHtmlBodyForStorageSeed'
import { models, seeds, versions, metadata } from '@/seedSchema'
import { findFileInDir } from '@/storageValue/findFile'

function msToUnixSeconds(ms: number | null | undefined): number {
  if (ms == null || !Number.isFinite(ms)) return 0
  // Heuristic: values already in seconds are small; ms are large
  if (ms > 1e12) return Math.floor(ms / 1000)
  if (ms > 1e10) return Math.floor(ms / 1000)
  return Math.floor(ms)
}


function parsePropertyValue(raw: string | null | undefined): unknown {
  if (raw == null) return ''
  const t = raw.trim()
  if (
    (t.startsWith('[') && t.endsWith(']')) ||
    (t.startsWith('{') && t.endsWith('}'))
  ) {
    try {
      return JSON.parse(t)
    } catch {
      return raw
    }
  }
  return raw
}

/**
 * The local file holding an Html body that query names by its Arweave transaction (a gateway URL
 * or `ar://` after relation resolution) or by its storage seed's uid (`relations: 'uids'`):
 * `html/<storage seed local id>.html` as saveHtml writes it, else a download named after the
 * transaction.
 */
async function findLocalHtmlBody(value: string): Promise<string | undefined> {
  const txId = parseArweaveTransactionLink(value)?.transactionId
  if (txId) {
    const row = await getMetadata({ storageTransactionId: txId })
    const localId = row?.seedLocalId ?? (row?.seedUid ? await resolveHtmlStorageSeedLocalId(row.seedUid) : undefined)
    return findFileInDir('html', [localId && `${localId}.html`, txId])
  }
  if (isValidEasAttestationUid(value)) {
    const localId = await resolveHtmlStorageSeedLocalId(value)
    return localId ? findFileInDir('html', [`${localId}.html`]) : undefined
  }
  return undefined
}

/**
 * Revocation as this database knows it. `revoked_at` (unix seconds) is the local truth: sync keeps
 * EAS's revocationTime there and unpublish stamps it before EAS's index catches up, while
 * `attestation_raw` only records what EAS said when the row was fetched.
 */
function isRevokedLocally(revokedAt: number | null | undefined): boolean {
  return revokedAt != null && revokedAt !== 0
}

/** Overrides the fetch-time `revoked`/`revocationTime` of a stored attestation with `revoked_at`. */
function withLocalRevocation(
  att: AttestationLike,
  revokedAt: number | null | undefined,
): LocalAttestation {
  const revoked = isRevokedLocally(revokedAt)
  return { ...att, revoked, revocationTime: revoked ? revokedAt! : 0 }
}

/**
 * The remote source carries EAS's `revoked`/`revocationTime`, which the query layer reads (e.g.
 * `pickLatestPropertyAttestationsByRefAndSchema` skips revoked properties); the local source sets
 * them from `revoked_at`.
 */
type LocalAttestation = AttestationLike & { revoked: boolean; revocationTime: number }

function attestationFromRaw(raw: string | null | undefined): AttestationLike | null {
  if (!raw || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw) as AttestationLike
    if (parsed && typeof parsed.id === 'string') return parsed
  } catch {
    // fall through
  }
  return null
}

/** The one of `names` (EAS names) whose model schema `schemaUid` is. */
const nameOfSchemaUid = (schemaUid: string | null | undefined, names: readonly string[]): string | undefined =>
  schemaUid ? names.find((name) => seedSchemaUid(`bytes32 ${name}`).toLowerCase() === schemaUid.toLowerCase()) : undefined

/**
 * Every EAS name of the models that were renamed (ADR 0043). `seeds.type` has a model's current
 * name; a Seed published before the rename is attested under one of the others.
 */
async function renamedModelNames(): Promise<string[]> {
  const rows: { previousNames: string[] | null }[] = await BaseDb.getAppDb()
    .select({ previousNames: models.previousNames })
    .from(models)
    .where(isNotNull(models.previousNames))
  return [...new Set(rows.flatMap((row) => row.previousNames ?? []).map(easName))]
}

function seedRowToAttestation(row: {
  uid: string | null
  schemaUid: string | null
  type: string | null
  publisher: string | null
  attestationRaw: string | null
  attestationCreatedAt: number | null
  revokedAt?: number | null
}, earlierNames: readonly string[]): LocalAttestation | null {
  if (!row.uid || !isValidEasAttestationUid(row.uid)) return null
  const fromRaw = attestationFromRaw(row.attestationRaw)
  if (fromRaw) {
    // The EAS schema name ("post"), which `seeds.type` also holds unless the model was renamed.
    const schemaName =
      fromRaw.schema?.schemaNames?.[0]?.name ?? nameOfSchemaUid(row.schemaUid, earlierNames) ?? row.type ?? 'unknown'
    return withLocalRevocation(
      {
        ...fromRaw,
        id: row.uid,
        schema: {
          schemaNames: [{ name: schemaName }],
        },
        timeCreated:
          fromRaw.timeCreated ||
          msToUnixSeconds(row.attestationCreatedAt),
        attester: fromRaw.attester ?? row.publisher ?? undefined,
        schemaId: fromRaw.schemaId || row.schemaUid || '',
      },
      row.revokedAt,
    )
  }

  const schemaName = nameOfSchemaUid(row.schemaUid, earlierNames) ?? row.type ?? 'unknown'
  return withLocalRevocation(
    {
      id: row.uid,
      decodedDataJson: '',
      refUID: '0x0000000000000000000000000000000000000000000000000000000000000000',
      schemaId: row.schemaUid || '',
      timeCreated: msToUnixSeconds(row.attestationCreatedAt),
      attester: row.publisher ?? undefined,
      schema: { schemaNames: [{ name: schemaName }] },
    },
    row.revokedAt,
  )
}

function versionRowToAttestation(row: {
  uid: string | null
  seedUid: string | null
  publisher: string | null
  attestationRaw: string | null
  attestationCreatedAt: number | null
  revokedAt?: number | null
}): LocalAttestation | null {
  if (!row.uid || !isValidEasAttestationUid(row.uid)) return null
  if (!row.seedUid) return null
  const fromRaw = attestationFromRaw(row.attestationRaw)
  if (fromRaw) {
    return withLocalRevocation(
      {
        ...fromRaw,
        id: row.uid,
        refUID: row.seedUid,
        timeCreated:
          fromRaw.timeCreated ||
          msToUnixSeconds(row.attestationCreatedAt),
        attester: fromRaw.attester ?? row.publisher ?? undefined,
      },
      row.revokedAt,
    )
  }
  return withLocalRevocation(
    {
      id: row.uid,
      decodedDataJson: '',
      refUID: row.seedUid,
      schemaId: '',
      timeCreated: msToUnixSeconds(row.attestationCreatedAt),
      attester: row.publisher ?? undefined,
    },
    row.revokedAt,
  )
}

function metadataRowToAttestation(row: {
  uid: string | null
  schemaUid: string | null
  propertyName: string | null
  propertyValue: string | null
  easDataType: string | null
  versionUid: string | null
  publisher: string | null
  attestationRaw: string | null
  attestationCreatedAt: number | null
  revokedAt?: number | null
}): LocalAttestation | null {
  if (!row.uid || !isValidEasAttestationUid(row.uid)) return null
  if (!row.versionUid) return null

  const fromRaw = attestationFromRaw(row.attestationRaw)
  if (fromRaw) {
    return withLocalRevocation(
      {
        ...fromRaw,
        id: row.uid,
        refUID: row.versionUid,
        schemaId: fromRaw.schemaId || row.schemaUid || '',
        timeCreated:
          fromRaw.timeCreated ||
          msToUnixSeconds(row.attestationCreatedAt),
        attester: fromRaw.attester ?? row.publisher ?? undefined,
      },
      row.revokedAt,
    )
  }

  const name = row.propertyName
    ? easName(row.propertyName)
    : 'unknown'
  const value = parsePropertyValue(row.propertyValue)
  const type = row.easDataType || 'string'
  return withLocalRevocation(
    {
      id: row.uid,
      decodedDataJson: JSON.stringify([{ value: { name, value, type } }]),
      refUID: row.versionUid,
      schemaId: row.schemaUid || '',
      timeCreated: msToUnixSeconds(row.attestationCreatedAt),
      attester: row.publisher ?? undefined,
    },
    row.revokedAt,
  )
}

/** The UTC calendar month as unix seconds: `startTs` inclusive, `endTs` (next month) exclusive. */
function monthBoundsUnix(year: number, month: number): {
  startTs: number
  endTs: number
} {
  return {
    startTs: Date.UTC(year, month - 1, 1) / 1000,
    endTs: Date.UTC(year, month, 1) / 1000,
  }
}

async function listPublishedSeedRows(
  schemaName: string,
  opts?: { startTs?: number; endTs?: number } & SeedListFilter & SeedListNames,
): Promise<AttestationLike[]> {
  const appDb = BaseDb.getAppDb()
  if (!appDb) return []

  const snakeType = schemaName.includes('_')
    ? schemaName
    : schemaName.replace(/([A-Z])/g, (m, i) =>
        i === 0 ? m.toLowerCase() : `_${m.toLowerCase()}`,
      )
  // Prefer exact type match (EAS schema names are usually lowercase singular)
  const typeCandidates = Array.from(
    new Set([
      schemaName,
      schemaName.toLowerCase(),
      snakeType.toLowerCase(),
      easName(schemaName),
      ...(opts?.earlierNames ?? []),
    ]),
  )

  const rows = await appDb
    .select({
      uid: seeds.uid,
      schemaUid: seeds.schemaUid,
      type: seeds.type,
      publisher: seeds.publisher,
      attestationRaw: seeds.attestationRaw,
      attestationCreatedAt: seeds.attestationCreatedAt,
      revokedAt: seeds.revokedAt,
      markedForDeletion: seeds._markedForDeletion,
    })
    .from(seeds)
    .where(
      and(
        inArray(seeds.type, typeCandidates),
        isNotNull(seeds.uid),
        // The query layer passes `0x` + hex only, so no LIKE wildcards to escape.
        opts?.uidPrefix ? like(seeds.uid, `${opts.uidPrefix}%`) : undefined,
        or(isNull(seeds.revokedAt), eq(seeds.revokedAt, 0)),
        or(
          isNull(seeds._markedForDeletion),
          eq(seeds._markedForDeletion, 0),
        ),
      ),
    )
    .orderBy(desc(seeds.attestationCreatedAt))

  // The attester is in `attestation_raw` (or `publisher`), so it's matched here, not in SQL.
  const attesters = opts?.attesters ? new Set(opts.attesters) : undefined
  const out: AttestationLike[] = []
  for (const row of rows) {
    if (!row.uid || !isValidEasAttestationUid(row.uid)) continue
    const att = seedRowToAttestation(row, [])
    if (!att) continue
    if (attesters && !attesters.has(att.attester?.toLowerCase() ?? '')) continue
    // Must have at least one published version that is not revoked: the SDK's latest published
    // version skips revoked ones, so a seed whose versions were all revoked has none.
    const versionRows = await appDb
      .select({
        uid: versions.uid,
        revokedAt: versions.revokedAt,
      })
      .from(versions)
      .where(eq(versions.seedUid, row.uid))
      .orderBy(desc(versions.createdAt))

    const hasPublished = versionRows.some(
      (v: { uid: string | null; revokedAt: number | null }) =>
        v.uid && isValidEasAttestationUid(v.uid) && !isRevokedLocally(v.revokedAt),
    )
    if (!hasPublished) continue

    // The requested model's EAS name, or the earlier one the seed is under, as the remote source gives it
    att.schema = { schemaNames: [{ name: nameOfSchemaUid(att.schemaId, opts?.earlierNames ?? []) ?? easName(schemaName) }] }

    if (opts?.startTs != null || opts?.endTs != null) {
      const t = att.timeCreated
      if (opts.startTs != null && t < opts.startTs) continue
      if (opts.endTs != null && t >= opts.endTs) continue
    }
    out.push(att)
  }
  return out
}

/**
 * SDK local QueryDataSource: published Seeds/Versions/metadata from SQLite.
 *
 * Revocation follows the local `revoked_at` columns, not the stored `attestation_raw`: rows with
 * `revoked_at` set are left out (as the remote source leaves out revoked attestations) and returned
 * attestations carry `revoked`/`revocationTime` from those columns.
 *
 * A local delete (`_markedForDeletion`) hides a seed from the listings only. `getSeedByUid` and
 * `getSeedsByUids` return it, as `Item.find` does: the published record still stands, and seeds
 * that relate to it still expand.
 */
export function createLocalQueryDataSource(): QueryDataSource {
  return {
    kind: 'local',

    async getSeedByUid(seedUid: string): Promise<AttestationLike | null> {
      const appDb = BaseDb.getAppDb()
      if (!appDb || !seedUid) return null

      const rows = await appDb
        .select({
          uid: seeds.uid,
          schemaUid: seeds.schemaUid,
          type: seeds.type,
          publisher: seeds.publisher,
          attestationRaw: seeds.attestationRaw,
          attestationCreatedAt: seeds.attestationCreatedAt,
          revokedAt: seeds.revokedAt,
        })
        .from(seeds)
        .where(eq(seeds.uid, seedUid))
        .limit(1)

      const row = rows[0]
      if (!row?.uid || !isValidEasAttestationUid(row.uid)) return null
      if (isRevokedLocally(row.revokedAt)) return null

      return seedRowToAttestation(row, await renamedModelNames())
    },

    async listSeedsBySchemaName(
      schemaName: string,
      opts: { limit: number; skip: number } & SeedListFilter & SeedListNames,
    ): Promise<AttestationLike[]> {
      const matching = await listPublishedSeedRows(schemaName, {
        uidPrefix: opts.uidPrefix,
        attesters: opts.attesters,
        earlierNames: opts.earlierNames,
      })
      return matching.slice(opts.skip, opts.skip + opts.limit)
    },

    async listSeedsBySchemaNameForMonth(
      schemaName: string,
      year: number,
      month: number,
      opts?: SeedListNames,
    ): Promise<AttestationLike[]> {
      const { startTs, endTs } = monthBoundsUnix(year, month)
      return listPublishedSeedRows(schemaName, { startTs, endTs, earlierNames: opts?.earlierNames })
    },

    async getVersionsForSeed(seedUid: string): Promise<AttestationLike[]> {
      return this.getVersionsForSeeds([seedUid])
    },

    async getVersionsForSeeds(
      seedUids: string[],
      opts?: { includeRevoked?: boolean },
    ): Promise<AttestationLike[]> {
      const appDb = BaseDb.getAppDb()
      if (!appDb || seedUids.length === 0) return []

      const rows = await appDb
        .select({
          uid: versions.uid,
          seedUid: versions.seedUid,
          publisher: versions.publisher,
          attestationRaw: versions.attestationRaw,
          attestationCreatedAt: versions.attestationCreatedAt,
          revokedAt: versions.revokedAt,
        })
        .from(versions)
        .where(inArray(versions.seedUid, seedUids))

      // Like the remote source (EAS queries exclude revoked attestations by default; with
      // includeRevoked they come back marked `revoked`).
      const out: AttestationLike[] = []
      for (const row of rows) {
        if (isRevokedLocally(row.revokedAt) && !opts?.includeRevoked) continue
        const att = versionRowToAttestation(row)
        if (att) out.push(att)
      }
      return out
    },

    async getPropertiesForVersionUids(
      versionUids: string[],
    ): Promise<AttestationLike[]> {
      const appDb = BaseDb.getAppDb()
      if (!appDb || versionUids.length === 0) return []

      const rows = await appDb
        .select({
          uid: metadata.uid,
          schemaUid: metadata.schemaUid,
          propertyName: metadata.propertyName,
          propertyValue: metadata.propertyValue,
          easDataType: metadata.easDataType,
          versionUid: metadata.versionUid,
          publisher: metadata.publisher,
          attestationRaw: metadata.attestationRaw,
          attestationCreatedAt: metadata.attestationCreatedAt,
          revokedAt: metadata.revokedAt,
        })
        .from(metadata)
        .where(inArray(metadata.versionUid, versionUids))

      // Like the remote source, revoked property attestations are left out, so the query layer's
      // canonical pick (newest live per version and schema) matches the SDK's live-first readers.
      const out: AttestationLike[] = []
      for (const row of rows) {
        if (isRevokedLocally(row.revokedAt)) continue
        const att = metadataRowToAttestation(row)
        if (att) out.push(att)
      }
      return out
    },

    async getSeedsByUids(uids: string[]): Promise<AttestationLike[]> {
      const appDb = BaseDb.getAppDb()
      if (!appDb || uids.length === 0) return []

      const rows = await appDb
        .select({
          uid: seeds.uid,
          schemaUid: seeds.schemaUid,
          type: seeds.type,
          publisher: seeds.publisher,
          attestationRaw: seeds.attestationRaw,
          attestationCreatedAt: seeds.attestationCreatedAt,
          revokedAt: seeds.revokedAt,
        })
        .from(seeds)
        .where(inArray(seeds.uid, uids))

      const earlierNames = await renamedModelNames()
      const out: AttestationLike[] = []
      for (const row of rows) {
        if (isRevokedLocally(row.revokedAt)) continue
        const att = seedRowToAttestation(row, earlierNames)
        if (att) out.push(att)
      }
      return out
    },

    async readStorageBody(ref: {
      propertyName: string
      value: unknown
      localPathHint?: string
    }): Promise<string | null> {
      try {
        if (ref.localPathHint) {
          const text = await BaseFileManager.readFileAsString(ref.localPathHint)
          if (text) return text
        }

        // Common layout: html/{name}.html under filesDir
        if (typeof ref.value === 'string') {
          const v = ref.value.trim()
          const stored = await findLocalHtmlBody(v)
          if (stored) {
            const text = await BaseFileManager.readFileAsString(stored)
            if (text) return text
          }
          // Absolute or relative file path already on disk
          if (v.includes('/') && !v.startsWith('http')) {
            try {
              const text = await BaseFileManager.readFileAsString(v)
              if (text) return text
            } catch {
              // try under html/
            }
          }
          const htmlPath = BaseFileManager.getFilesPath('html', v.endsWith('.html') ? v : `${v}.html`)
          try {
            const text = await BaseFileManager.readFileAsString(htmlPath)
            if (text) return text
          } catch {
            // fall through
          }
        }
      } catch {
        return null
      }
      return null
    },
  }
}
