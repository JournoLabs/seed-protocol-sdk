import { describe, expect, it } from 'vitest'
import { recordPublishRequests } from '@/db/write/recordPublishRequests'
import { BaseDb } from '@/db/Db/BaseDb'
import {
  claimPublishAttempt,
  countRecordedPublishParts,
  findOpenPublishAttempts,
  findPublishAttemptsByNonceKey,
  findRecordedPublishAttempts,
  findRecordedPublishParts,
  updatePublishAttempt,
  type NewPublishAttempt,
} from '@/db/write/publishAttempts'

// No client, no BaseDb.configure(): the state before a host has set the SDK up.
describe('publish attempt reads and writes before the database is set up', () => {
  it('starts with no database configured', () => {
    expect(BaseDb.isAppDbReady()).toBe(false)
  })

  const calls: Array<[string, () => Promise<unknown>]> = [
    ['findOpenPublishAttempts', () => findOpenPublishAttempts(['s'])],
    ['countRecordedPublishParts', () => countRecordedPublishParts(['r'])],
    ['findPublishAttemptsByNonceKey', () => findPublishAttemptsByNonceKey('1')],
    ['findRecordedPublishParts', () => findRecordedPublishParts('r')],
    ['findRecordedPublishAttempts', () => findRecordedPublishAttempts(['s'])],
    ['claimPublishAttempt', () => claimPublishAttempt({} as NewPublishAttempt)],
    ['updatePublishAttempt', () => updatePublishAttempt('id', { status: 'recorded' })],
    ['recordPublishRequests', () => recordPublishRequests([], { attemptId: 'a' })],
  ]
  it.each(calls)('%s rejects with "the database is not ready"', async (name, call) => {
    await expect(call()).rejects.toThrow(`${name}: the database is not ready`)
  })
})
