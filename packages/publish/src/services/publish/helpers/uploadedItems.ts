import type { ArweaveTransactionInfo, PublishMachineContext, UploadedItem } from '../../../types'

/**
 * The items of several uploads, each id once. An id with a known size in any of them keeps it.
 * `undefined` when any list is: what that one uploaded isn't known.
 */
export function mergeUploadedItems(...lists: Array<UploadedItem[] | undefined>): UploadedItem[] | undefined {
  const bytesById = new Map<string, number | null>()
  for (const list of lists) {
    if (!list) return undefined
    for (const { id, bytes } of list) bytesById.set(id, bytesById.get(id) ?? bytes)
  }
  return [...bytesById].map(([id, bytes]) => ({ id, bytes }))
}

/** The run's uploaded items with those of the upload step that just finished added. */
export function withFinishedUploads(
  context: Pick<PublishMachineContext, 'uploadedItems' | 'arweaveTransactions' | 'uploadSizes'>,
): UploadedItem[] | undefined {
  const finished = (context.arweaveTransactions ?? []).map(({ transaction }: ArweaveTransactionInfo, i) => ({
    id: transaction.id,
    bytes: context.uploadSizes?.[i] ?? null,
  }))
  return mergeUploadedItems(context.uploadedItems, finished)
}

/** The bytes of all the items, or null when the list or any size isn't known. */
export function totalUploadedBytes(items: UploadedItem[] | undefined): number | null {
  if (!items) return null
  let total = 0
  for (const { bytes } of items) {
    if (bytes === null) return null
    total += bytes
  }
  return total
}
