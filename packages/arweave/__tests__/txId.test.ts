import { describe, expect, it } from 'vitest'
import { extractArweaveTxId } from '../src/index.js'

const TX = 'JYeiPzuglpwr4cMRmCDFFmROnzXwdrDZAzg8vaZZRpY'

describe('extractArweaveTxId', () => {
  it.each([
    ['a bare id', TX],
    ['an id with spaces around it', ` ${TX} `],
    ['an id with an extension', `${TX}.webp`],
    ['a gateway URL', `https://arweave.net/raw/${TX}?w=480`],
    ['an ar:// URL', `ar://${TX}`],
  ])('finds the id in %s', (_name, raw) => {
    expect(extractArweaveTxId(raw)).toBe(TX)
  })

  it.each([
    ['nothing', undefined],
    ['an empty string', ''],
    ['a shorter run', TX.slice(1)],
    ['a longer run', `${TX}x`],
    ['an EAS uid', '0x' + 'ab'.repeat(32)],
    ['a URL with an EAS uid', `https://example.com/${'0x' + 'ab'.repeat(32)}`],
  ])('finds none in %s', (_name, raw) => {
    expect(extractArweaveTxId(raw)).toBeUndefined()
  })
})
