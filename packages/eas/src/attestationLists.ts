import { BaseEasClient } from './EasClient/BaseEasClient.js'
import { BaseQueryClient } from './QueryClient/BaseQueryClient.js'
import { timedFetchQuery } from './easTiming.js'
import { GET_PAIR_HALVES } from './queries.js'
import type { PairHalfAttestation } from './pairs.js'

/** Values per `in` filter, so a request body stays small. */
const ADDRESSES_PER_REQUEST = 200

const BYTES32 = /^0x[0-9a-f]{64}$/

/**
 * Attestations of `schemaUids` matching any value of any list in `lists` (field name to values,
 * already normalised), revoked ones included, newest first, each once. One request per chunk of
 * {@link ADDRESSES_PER_REQUEST} values per list; none when every list is empty.
 */
export async function fetchAttestationsMatching(
  queryName: string,
  schemaUids: readonly string[],
  lists: Record<string, readonly string[]>,
): Promise<PairHalfAttestation[]> {
  const schemas = [...new Set(schemaUids.map((uid) => uid.toLowerCase()))].sort()
  if (schemas.length === 0) return []
  const entries = Object.entries(lists).filter(([, values]) => values.length > 0)
  const longest = Math.max(0, ...entries.map(([, values]) => values.length))

  // One request per chunk, matching any list.
  const filters: Record<string, unknown>[] = []
  for (let i = 0; i < longest; i += ADDRESSES_PER_REQUEST) {
    const any: Record<string, unknown>[] = []
    for (const [field, values] of entries) {
      const chunk = values.slice(i, i + ADDRESSES_PER_REQUEST)
      if (chunk.length > 0) any.push({ [field]: { in: chunk } })
    }
    filters.push(any.length === 1 ? any[0]! : { OR: any })
  }
  if (filters.length === 0) return []

  const queryClient = BaseQueryClient.getQueryClient()
  const easClient = BaseEasClient.getEasClient()
  const responses = await Promise.all(
    filters.map(
      (filter) =>
        timedFetchQuery(queryClient, {
          queryKey: [queryName, schemas, filter],
          queryFn: async () =>
            easClient.request(GET_PAIR_HALVES, { where: { AND: [{ schemaId: { in: schemas } }, filter] } }),
        }) as Promise<{ halves: PairHalfAttestation[] }>,
    ),
  )

  const byId = new Map<string, PairHalfAttestation>()
  for (const { halves } of responses) {
    for (const half of halves ?? []) {
      const id = half.id.toLowerCase()
      byId.set(id, {
        ...half,
        id,
        schemaId: half.schemaId.toLowerCase(),
        attester: half.attester.toLowerCase(),
        recipient: half.recipient.toLowerCase(),
        refUID: half.refUID.toLowerCase(),
        revocationTime: Number(half.revocationTime ?? 0),
      })
    }
  }
  return [...byId.values()].sort((a, b) => b.timeCreated - a.timeCreated || (a.id < b.id ? 1 : -1))
}

/** Named bytes32 fields of EAS `decodedDataJson`, lowercase; null if one is missing or not bytes32. */
export function decodeBytes32Fields<K extends string>(decodedDataJson: string, names: readonly K[]): Record<K, string> | null {
  let fields: unknown
  try {
    fields = JSON.parse(decodedDataJson)
  } catch {
    return null
  }
  if (!Array.isArray(fields)) return null
  const out = {} as Record<K, string>
  for (const name of names) {
    const field = fields.find((f) => (f as { name?: unknown })?.name === name) as
      | { value?: { value?: unknown } }
      | undefined
    const value = field?.value?.value
    if (typeof value !== 'string' || !BYTES32.test(value.toLowerCase())) return null
    out[name] = value.toLowerCase()
  }
  return out
}

