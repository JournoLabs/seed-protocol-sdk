import { BaseEasClient } from './EasClient/BaseEasClient.js'
import { BaseQueryClient } from './QueryClient/BaseQueryClient.js'
import { GET_SCHEMAS } from './queries.js'
import { timedFetchQuery } from './easTiming.js'
import type { Schema as EASSchema } from './graphql/gql/schema.js'
import { seedSchemaUid } from './seedSchemaUid.js'
import {
  compareNameMatchTiers,
  DEFAULT_NAME_MATCH_LEVEL,
  easName,
  easNamesToFetch,
  matchEasName,
  nameMatchTier,
  type NameMatchLevel,
  type NameMatchTier,
} from './easNames.js'

/** A local model name and the nameMatch level (ADR 0009) its EAS names match at. */
export type ModelSchemaLookup = {
  name: string
  level?: NameMatchLevel
  /** Names the model had before (ADR 0043), looked up and matched at the same level. */
  previousNames?: readonly string[]
}

/** An EAS model schema and the local model name it matched. */
export type EasModelSchemaMatch = {
  schema: EASSchema
  modelName: string
  tier: NameMatchTier
  /** The schema has a name the model had before (ADR 0043): its seeds are read, never written. */
  earlier?: boolean
}

/** The definition of a model's seed schema on EAS: `bytes32 <easName>` (ADR 0008). */
export const modelSchemaDefinition = (modelName: string): string => `bytes32 ${easName(modelName)}`

const BYTES32_PREFIX = 'bytes32 '

type ModelNames = { level: NameMatchLevel; previousNames: Set<string> }

/**
 * One entry per name; a name given at two levels (two schemas defining it) takes the tighter, and
 * the earlier names of both.
 */
const modelsByName = (models: readonly ModelSchemaLookup[]): Map<string, ModelNames> => {
  const byName = new Map<string, ModelNames>()
  for (const { name, level = DEFAULT_NAME_MATCH_LEVEL, previousNames = [] } of models) {
    if (!name) continue
    const current = byName.get(name)
    if (!current) {
      byName.set(name, { level, previousNames: new Set(previousNames) })
      continue
    }
    if (compareNameMatchTiers(level, current.level) < 0) current.level = level
    for (const previous of previousNames) current.previousNames.add(previous)
  }
  return byName
}

/**
 * The EAS model schemas (`bytes32 <name>`) the given local model names can match, in one request:
 * every name each model and its earlier names can match at its level (`easNamesToFetch`; at `exact`
 * only `bytes32 <easName>`), each as Seed registers it (zero resolver, revocable; {@link seedSchemaUid}),
 * so a stranger's registration of the same definition isn't returned. A superset;
 * {@link matchEasModelSchemas} says which model each is for.
 * Empty when the EAS clients aren't configured. Throws when the request fails.
 */
export const fetchEasModelSchemas = async (models: readonly ModelSchemaLookup[]): Promise<EASSchema[]> => {
  const byName = modelsByName(models)
  if (byName.size === 0) return []

  const queryClient = BaseQueryClient.getQueryClient()
  const easClient = BaseEasClient.getEasClient()
  if (!queryClient || !easClient) return []

  const definitions = new Set<string>()
  for (const [name, { level, previousNames }] of byName) {
    for (const modelName of [name, ...previousNames]) {
      for (const easSchemaName of easNamesToFetch(modelName, level)) definitions.add(`${BYTES32_PREFIX}${easSchemaName}`)
    }
  }
  const sorted = [...definitions].sort()
  const uids = sorted.map(seedSchemaUid)
  const result = (await timedFetchQuery(queryClient, {
    queryKey: ['fetchEasModelSchemas', sorted],
    queryFn: async () => easClient.request(GET_SCHEMAS, { where: { id: { in: uids } } }),
  })) as { schemas?: EASSchema[] } | undefined
  // Only the UIDs asked for, in case the indexer answers loosely.
  const wanted = new Set(uids)
  return (result?.schemas ?? []).filter((schema) => wanted.has(schema.id?.toLowerCase() as `0x${string}`))
}

/**
 * The local model each EAS model schema stands for, by `matchEasName` at each model's level: the
 * tightest tier wins, a tie matches nothing, and unmatched schemas are left out. Same-named models
 * are one candidate, since they share one EAS schema. A match at tier `exact` that isn't `earlier` is
 * the schema publish writes the model's new seeds under; looser matches are schemas older SDKs
 * published under and `earlier` ones are from before a rename, both for reading their seeds.
 */
export const matchEasModelSchemas = (
  schemas: readonly EASSchema[],
  models: readonly ModelSchemaLookup[],
): EasModelSchemaMatch[] => {
  const byName = modelsByName(models)
  const candidates = [...byName].flatMap(([name, { level, previousNames }]) => [
    { value: name, name, level },
    ...[...previousNames].map((previous) => ({ value: name, name: previous, level, earlier: true })),
  ])
  const matches: EasModelSchemaMatch[] = []
  for (const schema of schemas) {
    if (!schema.schema?.startsWith(BYTES32_PREFIX)) continue
    const easSchemaName = schema.schema.slice(BYTES32_PREFIX.length)
    const match = matchEasName(easSchemaName, candidates)
    if (match.kind !== 'match') continue
    const earlier = nameMatchTier(match.value, easSchemaName) !== match.tier
    matches.push({ schema, modelName: match.value, tier: match.tier, ...(earlier && { earlier }) })
  }
  return matches
}

/** {@link fetchEasModelSchemas} then {@link matchEasModelSchemas}. Throws when the request fails. */
export const getEasModelSchemasForNames = async (
  models: readonly ModelSchemaLookup[],
): Promise<EasModelSchemaMatch[]> => matchEasModelSchemas(await fetchEasModelSchemas(models), models)
