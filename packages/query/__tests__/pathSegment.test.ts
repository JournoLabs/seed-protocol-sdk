import { describe, expect, it } from 'vitest'
import { toPathSegment } from '../src/index'

describe('toPathSegment', () => {
  it('keeps names of letters, digits, - and _ as they are', () => {
    for (const name of ['post', 'Field_Note-2', '0x' + 'ab'.repeat(32), 'a'.repeat(120)]) {
      expect(toPathSegment(name)).toBe(name)
    }
  })

  it('gives other and longer names a segment of their own', () => {
    const names = ['../../x', '.._.._x', '______x', 'a.b', 'a/b', 'a_b', 'a'.repeat(120), 'a'.repeat(121), 'a'.repeat(122)]
    const segments = names.map(toPathSegment)
    for (const segment of segments) expect(segment).toMatch(/^[a-zA-Z0-9_-]{1,140}$/)
    expect(new Set(segments).size).toBe(names.length)
  })
})
