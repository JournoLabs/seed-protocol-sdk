import { and, eq, sql, type SQL } from 'drizzle-orm'
import { metadata, properties } from '@/seedSchema'

/**
 * Where-clause for a model's properties: its rows without those its schema file dropped
 * (`properties.is_dropped`). Everything that lists, validates or publishes a model's properties
 * reads through it. Lookups by id, and by name for stored values, still find a dropped row.
 */
export const livePropertiesOf = (modelId: number): SQL =>
  and(eq(properties.modelId, modelId), eq(properties.isDropped, false))!

/** Where-clause on `metadata` that leaves out the values of dropped properties. */
export const ofLiveProperty = (): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM ${properties} WHERE ${properties.id} = ${metadata.propertyId} AND ${properties.isDropped} = 1)`
