import { enqueueActions } from 'xstate'

/** Replays, in order, the events that needed restore to have ended. */
export const drainPendingEvents = enqueueActions(({ context, enqueue }) => {
  const pending = context.pendingEvents ?? []
  if (pending.length === 0) return
  enqueue.assign({ pendingEvents: [] })
  for (const ev of pending) {
    enqueue.raise(ev)
  }
})
