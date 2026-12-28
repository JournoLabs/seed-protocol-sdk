import { afterEach, describe, expect, mock, test } from 'bun:test'
import { createActor, createMachine } from 'xstate'

const readyMock = mock(() => Promise.resolve())
let ensureResult: unknown = { outcome: 'no_wallet' }
const ensureMock = mock(async (..._args: unknown[]) => ensureResult)

mock.module('../services/publishManager', () => ({
  PublishManager: { ready: () => readyMock() },
}))
mock.module('./ensureWalletThenPublish', () => ({
  ensureWalletThenPublish: (...args: unknown[]) => ensureMock(...args),
}))

const realSdk = await import('@seedprotocol/sdk')

const { publishItem, waitForPublishActor } = await import('./publishItem')
const { PUBLISH_RUN_STATE_PHASES } = await import('./publishDisplayHelpers')
const { Item } = realSdk

/** Stand-in publish actor: starts in `running`, moves on `finish` to the given state. */
function fakePublishActor(endState: string, context: Record<string, unknown> = {}, final = true) {
  const machine = createMachine({
    initial: 'running',
    context,
    states: {
      running: { on: { finish: endState } },
      success: { type: 'final' },
      failure: { type: 'final' },
      stopping: { type: 'final' },
      attestationFailureRecoverable: final ? { type: 'final' } : {},
      attestationOutcomeUnknown: {},
    },
  })
  const actor = createActor(machine)
  actor.start()
  return actor
}

/** Stand-in item: a running actor, not in the Item cache. */
function fakeItem(seedLocalId: string) {
  const actor = createActor(createMachine({}))
  actor.start()
  const instance: any = { seedLocalId, getService: () => actor }
  instance.unload = () => Item.cache.release(instance)
  return instance
}
const item = fakeItem('seed-1')

afterEach(() => {
  readyMock.mockClear()
  ensureMock.mockClear()
})

describe('waitForPublishActor', () => {
  test('resolves on success', async () => {
    const actor = fakePublishActor('success')
    const done = waitForPublishActor(actor, 'seed-1')
    actor.send({ type: 'finish' })
    await expect(done).resolves.toBeUndefined()
  })

  test('resolves when the actor already succeeded', async () => {
    const actor = fakePublishActor('success')
    actor.send({ type: 'finish' })
    await expect(waitForPublishActor(actor, 'seed-1')).resolves.toBeUndefined()
  })

  test('rejects with the error and step on failure', async () => {
    const actor = fakePublishActor('failure', { error: new Error('upload refused'), errorStep: 'uploadingViaBundler' })
    const done = waitForPublishActor(actor, 'seed-1')
    actor.send({ type: 'finish' })
    await expect(done).rejects.toThrow('Publish of seed-1 failed at uploadingViaBundler: upload refused')
  })

  test('rejects with the upload size errors themselves, so the app can read their estimate', async () => {
    const { UploadNeedsConfirmError } = await import('../errors')
    const { estimateUpload } = await import('../services/publishCost/uploadEstimate')
    const error = new UploadNeedsConfirmError(estimateUpload({ uploadCount: 1, uploadBytes: 30 * 2 ** 20 }))
    const actor = fakePublishActor('failure', { error, errorStep: 'checking' })
    const done = waitForPublishActor(actor, 'seed-1')
    actor.send({ type: 'finish' })
    await expect(done).rejects.toBe(error)
  })

  test('rejects with PublishWalletMissingError itself when checking finds no wallet', async () => {
    const { PublishWalletMissingError } = await import('../errors')
    const error = new PublishWalletMissingError()
    const actor = fakePublishActor('failure', { error, errorStep: 'checking' })
    const done = waitForPublishActor(actor, 'seed-1')
    actor.send({ type: 'finish' })
    await expect(done).rejects.toBe(error)
  })

  test('rejects, pointing at retryAttestations, when attestation waits for a retry', async () => {
    const actor = fakePublishActor('attestationFailureRecoverable', { error: { message: 'nonce too low' } }, false)
    const done = waitForPublishActor(actor, 'seed-1')
    actor.send({ type: 'finish' })
    await expect(done).rejects.toThrow("nonce too low. Uploads are kept; retry with PublishManager.retryAttestations('seed-1')")
  })

  test.each(
    Object.entries(PUBLISH_RUN_STATE_PHASES)
      .filter(([, { awaitingRetry }]) => awaitingRetry)
      .map(([state]) => [state]),
  )('rejects when the run waits for a retry in %s', async (state) => {
    const machine = createMachine({
      initial: 'running',
      context: { error: new Error('boom') },
      states: { running: { on: { finish: state } }, [state]: {} },
    })
    const actor = createActor(machine)
    actor.start()
    const done = waitForPublishActor(actor, 'seed-1')
    actor.send({ type: 'finish' })
    await expect(done).rejects.toThrow("PublishManager.retryAttestations('seed-1')")
    actor.stop()
  })

  test('rejects with PublishRetractionError when revoking retracted properties fails', async () => {
    const machine = createMachine({
      initial: 'running',
      context: { error: new Error('revoke reverted') },
      states: { running: { on: { finish: 'retractionFailureRecoverable' } }, retractionFailureRecoverable: {} },
    })
    const actor = createActor(machine)
    actor.start()
    const done = waitForPublishActor(actor, 'seed-1')
    actor.send({ type: 'finish' })
    const error = await done.catch((e: unknown) => e)
    expect((error as Error).name).toBe('PublishRetractionError')
    expect((error as Error).message).toContain('Revoking the retracted properties of seed-1 failed: revoke reverted')
    actor.stop()
  })

  // Batch 18 item 4: the messages read as if nothing had been published
  describe('a split publish that failed after some parts landed', () => {
    // `partsSent` and `expectedParts` are what the run's snapshot and useItemPublishStatus report:
    // the parts recorded by every run of the publish.
    const run = { publishRunId: 'run-1', partsSent: 2, expectedParts: 3 }
    const failWith = async (state: string, context: Record<string, unknown>) => {
      const actor = fakePublishActor(state, { ...run, ...context }, false)
      const done = waitForPublishActor(actor, 'seed-1')
      actor.send({ type: 'finish' })
      return ((await done.catch((e: unknown) => e)) as Error).message
    }
    test('says how many parts are on chain in a failure, a recoverable failure and an unknown outcome', async () => {
      expect(await failWith('failure', { error: new Error('gas'), errorStep: 'sendingAttestations' })).toContain(
        'Publish of seed-1 failed at sendingAttestations: gas. 2 of 3 parts are on chain.',
      )
      expect(await failWith('attestationFailureRecoverable', { error: { message: 'nonce too low' } })).toContain(
        '2 of 3 parts are on chain.',
      )
      expect(await failWith('attestationOutcomeUnknown', { error: { message: 'unknown' } })).toContain(
        '2 of 3 parts are on chain.',
      )
    })

    test('names no total when the run has no estimate', async () => {
      const message = await failWith('attestationFailureRecoverable', {
        error: { message: 'boom' },
        partsSent: 1,
        expectedParts: undefined,
      })
      expect(message).toContain('1 part is on chain.')
    })

    test('adds nothing when no part is recorded', async () => {
      expect(await failWith('attestationFailureRecoverable', { error: { message: 'boom' }, partsSent: 0 })).not.toContain(
        'on chain',
      )
    })

    test('counts the parts of every run, as the status does, after a replaced or restarted publish', async () => {
      // This run sent one part; an earlier run under the same host key recorded two. partsSent
      // (rows of every run) is 3 of 4.
      const message = await failWith('attestationFailureRecoverable', {
        error: { message: 'boom' },
        publishRunId: 'run-2',
        partsSent: 3,
        expectedParts: 4,
      })
      expect(message).toContain('3 of 4 parts are on chain.')
    })
  })

  test('rejects when the publish is stopped', async () => {
    const actor = fakePublishActor('stopping')
    const done = waitForPublishActor(actor, 'seed-1')
    actor.send({ type: 'finish' })
    await expect(done).rejects.toThrow('Publish of seed-1 was stopped before it finished.')
  })
})

describe('publishItem', () => {
  test('starts the manager, passes options through, and waits for the publish', async () => {
    const actor = fakePublishActor('success')
    ensureResult = { outcome: 'started', publish: actor }
    const done = publishItem(item, { publishMode: 'new_version' })
    await Bun.sleep(0)
    actor.send({ type: 'finish' })
    await expect(done).resolves.toBeUndefined()
    expect(readyMock).toHaveBeenCalledTimes(1)
    expect(ensureMock).toHaveBeenCalledWith(item, { publishMode: 'new_version' })
  })

  // Batch 16 item 10
  test('rejects with PublishWalletMissingError when no wallet is connected', async () => {
    const { PublishWalletMissingError } = await import('../errors')
    ensureResult = { outcome: 'no_wallet' }
    await expect(publishItem(item)).rejects.toBeInstanceOf(PublishWalletMissingError)
  })

  test('rejects with the managed-account error', async () => {
    const error = new Error('managed account unavailable')
    ensureResult = { outcome: 'managed_not_ready', error }
    await expect(publishItem(item)).rejects.toBe(error)
  })

  test('holds a cached item until the publish settles', async () => {
    const cached = fakeItem('seed-held')
    Item.cache.add(cached, ['seed-held'], { hold: true })
    try {
      const actor = fakePublishActor('success')
      ensureResult = { outcome: 'started', publish: actor }
      const done = publishItem(cached)
      await Bun.sleep(0)
      expect(Item.cache.entryOf(cached)?.refCount).toBe(2)
      actor.send({ type: 'finish' })
      await done
      expect(Item.cache.entryOf(cached)?.refCount).toBe(1)
    } finally {
      Item.cache.remove(cached)
    }
  })

  test('rejects when the seed is already publishing', async () => {
    ensureResult = { outcome: 'already_publishing' }
    await expect(publishItem(item)).rejects.toThrow('already publishing in this tab or another')
  })

  test('rejects as stopped, not as already publishing, when it was stopped before it started', async () => {
    ensureResult = { outcome: 'stopped' }
    await expect(publishItem(item)).rejects.toThrow('Publish of seed-1 was stopped before it started.')
  })

  test('parked_in_other_tab throws a message sending the author to the other tab to retry', async () => {
    ensureResult = { outcome: 'parked_in_other_tab' }
    await expect(publishItem(item)).rejects.toThrow(
      'Publish of seed-1 did not start: it is parked after a failed attestation in another tab of this app. Retry it there.',
    )
  })

  test('attempt_open throws a message naming retryAttestations', async () => {
    ensureResult = { outcome: 'attempt_open' }
    await expect(publishItem(item)).rejects.toThrow("PublishManager.retryAttestations('seed-1')")
  })
})
