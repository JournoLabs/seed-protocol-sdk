import { checksumAddresses } from './utils.js'
import { withExcludeRevokedFilter } from './easRevokedFilter.js'
import { indexerUid } from './indexerUid.js'
import { BaseEasClient } from './EasClient/BaseEasClient.js'
import { BaseQueryClient } from './QueryClient/BaseQueryClient.js'
import { GET_SEEDS_LEAN } from './queries.js'
import { PUBLISHED_BY_SCHEMA_DEF, PUBLISHED_BY_SCHEMA_NAME } from './publishedByHelpers.js'
import type { Attestation } from './graphql/gql/schema.js'
import { seedSchemaUid } from './seedSchemaUid.js'

export type GetPublishedByFromEasParams = {
  /** Tool canonical wallet(s) that may have attested. */
  toolAddresses: string[]
  /** Optional seed UIDs used as refUID on the sidecar. */
  refUIDs?: string[]
  /**
   * PublishedBy schema UID. When omitted, {@link seedSchemaUid} of
   * {@link PUBLISHED_BY_SCHEMA_DEF}.
   */
  schemaUid?: string
  excludeRevoked?: boolean
}

/**
 * Query PublishedBy sidecar attestations by tool attester (and optional refUID / schema).
 */
export async function getPublishedByFromEas(
  params: GetPublishedByFromEasParams,
): Promise<Attestation[]> {
  const { toolAddresses, schemaUid, excludeRevoked = true } = params
  if (!toolAddresses.length) return []

  const attesterAddresses = checksumAddresses(toolAddresses)
  const refUIDs = (params.refUIDs ?? []).map(indexerUid)

  let where: Record<string, unknown> = {
    attester: { in: attesterAddresses },
  }

  // Its UID, not its name: anyone can attach a name to another schema (ADR 0035).
  where.schemaId = { equals: schemaUid ?? seedSchemaUid(PUBLISHED_BY_SCHEMA_DEF) }

  if (refUIDs.length) {
    where.refUID = { in: refUIDs }
  }

  if (excludeRevoked) {
    where = withExcludeRevokedFilter(where)
  }

  const queryClient = BaseQueryClient.getQueryClient()
  const easClient = BaseEasClient.getEasClient()

  const { itemSeeds } = (await queryClient.fetchQuery({
    queryKey: [
      'getPublishedByFromEas',
      excludeRevoked,
      schemaUid ?? PUBLISHED_BY_SCHEMA_NAME,
      [...attesterAddresses].sort(),
      [...refUIDs].sort(),
    ],
    queryFn: async () =>
      easClient.request(GET_SEEDS_LEAN, {
        where,
      }),
  })) as { itemSeeds: Attestation[] }

  return itemSeeds
}

export * from './publishedByHelpers.js'
