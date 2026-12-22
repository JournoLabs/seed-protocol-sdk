import type { AnyActorRef } from 'xstate'
import { enqueueActions } from 'xstate'
import { stopScopedOrStandaloneChild } from './stopScopedOrStandaloneChild'
import { interruptPublish } from '../interruptPublish'
import { isStoppedBeforeRestore } from '../stopsBeforeRun'

export const stopPublish = enqueueActions(({ context, event, enqueue, self }) => {
  const { publishProcesses, subscriptions } = context
  const { seedLocalId } = event as unknown as { seedLocalId: string }

  void interruptPublish(seedLocalId)

  const publishProcess = publishProcesses.get(seedLocalId)
  if (!publishProcess) {
    // Restore may not have come to it yet, and leaves it when it does.
    if (!isStoppedBeforeRestore(seedLocalId)) {
      console.warn(`Publish process with seedLocalId "${seedLocalId}" does not exist.`)
    }
    return
  }

  stopScopedOrStandaloneChild(self, publishProcess as AnyActorRef, enqueue)

  const subscriptionProcess = subscriptions.get(seedLocalId)
  if (subscriptionProcess) {
    stopScopedOrStandaloneChild(self, subscriptionProcess as AnyActorRef, enqueue)
  }

  const newPublishProcesses = new Map(publishProcesses)
  newPublishProcesses.delete(seedLocalId)
  const newSubscriptions = new Map(subscriptions)
  newSubscriptions.delete(seedLocalId)

  enqueue.assign({
    publishProcesses: newPublishProcesses,
    subscriptions: newSubscriptions,
  })
})
