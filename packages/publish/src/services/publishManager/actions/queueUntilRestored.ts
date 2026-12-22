import { assign } from 'xstate'

export const queueUntilRestored = assign(({ context, event }) => ({
  pendingEvents: [...(context.pendingEvents ?? []), event],
}))
