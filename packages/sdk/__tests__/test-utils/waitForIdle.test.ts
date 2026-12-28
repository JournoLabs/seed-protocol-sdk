import { describe, it, expect } from 'vitest'
import { assign, createActor, setup } from 'xstate'
import { waitForPropertyInstances } from './waitForIdle'

/** An actor with an Item service's `propertyInstances` context, and no instances until `add` is sent. */
const createItemLike = () => {
  const machine = setup({
    types: {} as {
      context: { propertyInstances?: Map<string, unknown> }
      events: { type: 'add'; name: string }
    },
  }).createMachine({
    context: {},
    on: {
      add: {
        actions: assign({
          propertyInstances: ({ context, event }) => new Map(context.propertyInstances).set(event.name, {}),
        }),
      },
    },
  })
  const service = createActor(machine).start()
  return { service, item: { getService: () => service } }
}

describe('waitForPropertyInstances', () => {
  it('rejects when the item gets no property instances in time', async () => {
    const { item } = createItemLike()
    await expect(waitForPropertyInstances(item, 1, 20)).rejects.toThrow(
      'Item had 0 property instances, expected at least 1 within 20ms',
    )
  })

  it('rejects when the item gets fewer than minCount', async () => {
    const { item, service } = createItemLike()
    service.send({ type: 'add', name: 'title' })
    await expect(waitForPropertyInstances(item, 2, 20)).rejects.toThrow('Item had 1 property instances, expected at least 2')
  })

  it('resolves once minCount instances are attached', async () => {
    const { item, service } = createItemLike()
    const waiting = waitForPropertyInstances(item, 2)
    service.send({ type: 'add', name: 'title' })
    service.send({ type: 'add', name: 'body' })
    await expect(waiting).resolves.toBeUndefined()
  })
})
