import { describe, expect, test } from 'bun:test'

describe('@seedprotocol/publish entry', () => {
  test('exports MissingSignedDataItemsError, so apps can match it with instanceof', async () => {
    const entry = await import('./index')
    const error = new entry.MissingSignedDataItemsError()
    expect(error).toBeInstanceOf(Error)
    expect(error.code).toBe('SIGNED_DATA_ITEMS_MISSING')
  })

  test('exports isRepeatingAttestationError', async () => {
    const entry = await import('./index')
    expect(typeof entry.isRepeatingAttestationError).toBe('function')
  })

  test('exports publishLockHolder, so a tab can tell whether it runs a publish', async () => {
    const entry = await import('./index')
    expect(await entry.publishLockHolder('seed-not-publishing')).toBeOneOf(['here', 'none'])
  })

  test('exports onPublishLockHolderChange, so a tab hears when to read publishLockHolder again', async () => {
    const entry = await import('./index')
    const unsubscribe = entry.onPublishLockHolderChange(() => {})
    expect(typeof unsubscribe).toBe('function')
    unsubscribe()
  })
})

describe('PublishServiceUnreachableError from the entry', () => {
  test('is exported with its guard, which also matches the JSON form a restored run holds', async () => {
    const entry = await import('./index')
    const err = new entry.PublishServiceUnreachableError('RPC_UNREACHABLE', 'https://rpc.test', false, null)
    expect(entry.isPublishServiceUnreachableError(err)).toBe(true)
    expect(entry.isPublishServiceUnreachableError(JSON.parse(JSON.stringify(err)))).toBe(true)
    expect(entry.isPublishServiceUnreachableError(new Error('Failed to fetch'))).toBe(false)
  })
})
