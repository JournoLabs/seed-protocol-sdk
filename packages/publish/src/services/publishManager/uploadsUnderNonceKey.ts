import { BaseDb, publishProcesses } from '@seedprotocol/sdk'
import { eq } from 'drizzle-orm'
import debug from 'debug'
import type { UploadedItem } from '~/types'
import { mergeUploadedItems } from '../publish/helpers/uploadedItems'
import { publishSavesSettled } from './actors/savePublish'

const logger = debug('seedProtocol:PublishManager:uploadsUnderNonceKey')

/**
 * What the seed's saved runs under the host's `nonceKey` uploaded, for a new run under that key to
 * count. Empty without a key. `undefined` when it isn't known: the rows can't be read, or a run
 * under the key was saved by a version that didn't record its uploads.
 */
export async function uploadsUnderNonceKey(
  seedLocalId: string,
  nonceKey: string | undefined,
): Promise<UploadedItem[] | undefined> {
  if (nonceKey === undefined) return []
  try {
    if (!BaseDb.isAppDbReady()) return undefined
    // A run stopped a moment ago may still be writing its last state.
    await publishSavesSettled(seedLocalId)
    const rows: Array<{ persistedSnapshot: string }> = await BaseDb.getAppDb()!
      .select({ persistedSnapshot: publishProcesses.persistedSnapshot })
      .from(publishProcesses)
      .where(eq(publishProcesses.seedLocalId, seedLocalId))
    const saved = rows.map(
      (row) =>
        (JSON.parse(row.persistedSnapshot) as { context?: { nonceKey?: string; uploadedItems?: UploadedItem[] } }).context,
    )
    return mergeUploadedItems(
      [],
      ...saved.filter((context) => context?.nonceKey === nonceKey).map((context) => context!.uploadedItems),
    )
  } catch (error) {
    logger('reading the uploads of earlier runs of %s failed: %O', seedLocalId, error)
    return undefined
  }
}
