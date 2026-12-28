import { and, eq, getTableColumns, or, SQL, sql } from 'drizzle-orm'
import { BaseDb } from '@/db/Db/BaseDb'
import { metadata } from '@/seedSchema'
import { METADATA_LATEST_FIRST_ORDER_SQL } from '@/helpers/compareMetadataRowsLatestFirst'
import { ofLiveProperty } from '@/db/read/liveProperties'
import { METADATA_PROPERTY_GROUP_KEY_SQL, metadataPropertyKeyColumn } from '@/db/read/metadataProperty'

/**
 * Metadata rows of a seed numbered per property in reader order (`rowNum = 1` is the value to
 * show): live rows before revoked ones, then newest first. See `compareMetadataRowsLatestFirst`.
 * A property is its property_id; rows with none group by property_name (decision D4).
 * Properties the schema file dropped are left out.
 * `propertyKey` is the property's schema key (properties.name), null for rows with no property_id.
 */
export const getMetadataLatest = ({seedLocalId, seedUid}: {seedLocalId?: string, seedUid?: string}) => {
  const appDb = BaseDb.getAppDb()

  const whereClauses: SQL[] = [ofLiveProperty()]

  if (seedLocalId && seedUid) {
    const orClause = or(
      eq(metadata.seedLocalId, seedLocalId),
      eq(metadata.seedUid, seedUid),
    )
    if (orClause) whereClauses.push(orClause)
  } else if (seedLocalId) {
    whereClauses.push(eq(metadata.seedLocalId, seedLocalId))
  } else if (seedUid) {
    whereClauses.push(eq(metadata.seedUid, seedUid))
  }

  const metadataColumns = getTableColumns(metadata)

  return appDb.$with('metadataLatest').as(
    appDb
      .select({
        ...metadataColumns,
        propertyKey: metadataPropertyKeyColumn().as('property_key'),
        rowNum: sql.raw(`
           ROW_NUMBER() OVER (
               PARTITION BY ${METADATA_PROPERTY_GROUP_KEY_SQL}
               ORDER BY ${METADATA_LATEST_FIRST_ORDER_SQL}
           )
          `).as('rowNum')
      })
      .from(metadata)
      .where(and(...whereClauses))
  )
}
