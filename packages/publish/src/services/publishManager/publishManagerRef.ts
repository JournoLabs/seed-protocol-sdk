/**
 * Holds a reference to the PublishManager service to avoid circular imports.
 * Subscribe actor uses this to call savePublish and onPublishDone.
 */
export type PublishManagerRef = {
  savePublish: (
    seedLocalId: string,
    publishProcess: { getPersistedSnapshot?: () => unknown; getSnapshot: () => unknown },
    options?: { triggerPublishDone?: boolean }
  ) => void
  onPublishDone: (seedLocalId: string) => void
  removeSubscription: (seedLocalId: string) => void
  /**
   * Stops the seed's run `publishRunId` and lets its lock go, leaving its row `in_progress` until a
   * wallet that publishes as its address takes it (#89): `'left'`. `'wait_here'` when there are no
   * Web Locks to hand it over with; `'pending'` for a run restored from its row that the manager
   * doesn't hold yet; `'not_held'` for any other run it doesn't hold.
   */
  leaveForWallet: (
    seedLocalId: string,
    publishRunId: string | undefined,
  ) => 'left' | 'wait_here' | 'pending' | 'not_held'
}

let ref: PublishManagerRef | null = null

export function setPublishManagerRef(r: PublishManagerRef) {
  ref = r
}

export function getPublishManagerRef(): PublishManagerRef | null {
  return ref
}
