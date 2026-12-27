import { describe, expect, it } from 'vitest'
import {
  attestedFieldValue,
  changelogValuesEqual,
  isRelationProperty,
  listRelationEasName,
  listRelationKeyIn,
  listRelationKeysByModel,
  publicListRelationPropertyKey,
  recordFieldValue,
  recordKeysOf,
  relationPropertyKey,
  seedSchemaModelName,
  seedSchemaUid,
} from '../src/lite/index.js'

const UID = `0x${'c'.repeat(64)}`
/** A reference slot the publish contract never filled. */
const UNFILLED = `0x${'0'.repeat(63)}2`

/** The record keys of an attested value, as assembly writes them. */
const keysFor = (easName: string, easType: string, raw: unknown, modelListKey?: string) =>
  recordKeysOf(easName, attestedFieldValue(easName, easType, raw)!, modelListKey)

describe('relation keys', () => {
  it('names a list by its schema key', () => {
    expect(publicListRelationPropertyKey('author_identity_ids')).toBe('authors')
    expect(relationPropertyKey('author_identity_ids', true)).toBe('authors')
    expect(keysFor('author_identity_ids', 'bytes32[]', [UID])).toEqual({ key: 'authors' })
  })

  it('drops _id from a single relation', () => {
    expect(relationPropertyKey('author_id', false)).toBe('author')
    expect(keysFor('author_id', 'bytes32', UID)).toEqual({ key: 'author' })
  })

  it("uses the model's key for a list, with its camelCase alias", () => {
    expect(keysFor('co_author_identity_ids', 'bytes32[]', [UID], 'co_authors')).toEqual({
      key: 'co_authors',
      alias: 'coAuthors',
    })
    // A single relation has no list key
    expect(relationPropertyKey('author_id', false, 'writers')).toBe('author')
  })

  it('keeps a plain field name, with its camelCase alias', () => {
    expect(keysFor('published_at', 'uint256', 16n)).toEqual({ key: 'published_at', alias: 'publishedAt' })
    expect(keysFor('external_id', 'string', 'abc')).toEqual({ key: 'external_id', alias: 'externalId' })
  })

  it('does not treat storage_transaction_id as a relation', () => {
    expect(isRelationProperty('storage_transaction_id', 'bytes32')).toBe(false)
    expect(isRelationProperty('author_id', 'bytes32')).toBe(true)
  })
})

describe('attestedFieldValue', () => {
  it('reads an integer as its decimal string, from the indexer or the decoder', () => {
    expect(attestedFieldValue('published_at', 'uint256', { type: 'BigNumber', hex: '0x10' })?.value).toBe('16')
    expect(attestedFieldValue('published_at', 'uint256', 16n)?.value).toBe('16')
    expect(attestedFieldValue('scores', 'uint256[]', [{ type: 'BigNumber', hex: '0x10' }, 17n])?.value).toEqual([
      '16',
      '17',
    ])
  })

  it('reads bool as a boolean', () => {
    expect(attestedFieldValue('featured', 'bool', 'true')).toEqual({ value: true, isRelation: false, isList: false })
    expect(attestedFieldValue('featured', 'bool', false)?.value).toBe(false)
  })

  it('is null for a removed value and an unfilled single reference', () => {
    expect(attestedFieldValue('summary', 'string', '')).toBeNull()
    expect(attestedFieldValue('author_id', 'bytes32', `0x${'0'.repeat(64)}`)).toBeNull()
    expect(attestedFieldValue('author_id', 'bytes32', UNFILLED)).toBeNull()
  })

  it('drops unfilled entries from a list', () => {
    expect(attestedFieldValue('author_identity_ids', 'bytes32[]', [UID, UNFILLED])).toEqual({
      value: [UID],
      isRelation: true,
      isList: true,
    })
  })

  it('is null for a missing value', () => {
    expect(attestedFieldValue('title', 'string', undefined)).toBeNull()
  })
})

describe('recordFieldValue', () => {
  /** The value a record holds. */
  const valueOf = (easName: string, easType: string, raw: unknown) => recordFieldValue(easName, easType, raw)?.value

  it('holds a bool as a string', () => {
    expect(recordFieldValue('featured', 'bool', true)).toEqual({ value: 'true', isRelation: false, isList: false })
    expect(valueOf('featured', 'bool', false)).toBe('false')
  })

  it('holds an array that is not a relation as JSON', () => {
    expect(recordFieldValue('keywords', 'string[]', ['a', 'b'])).toEqual({
      value: '["a","b"]',
      isRelation: false,
      isList: false,
    })
  })

  it('holds a relation list without its unfilled entries', () => {
    expect(recordFieldValue('author_identity_ids', 'bytes32[]', [UID, UNFILLED])).toEqual({
      value: [UID],
      isRelation: true,
      isList: true,
    })
  })

  it('holds a number as its decimal string, from the indexer or the decoder', () => {
    expect(valueOf('published_at', 'uint256', { type: 'BigNumber', hex: '0x10' })).toBe('16')
    expect(valueOf('published_at', 'uint256', 16n)).toBe('16')
  })

  it('holds a number array as JSON of decimal strings, from the indexer or the decoder', () => {
    const indexed = [
      { type: 'BigNumber', hex: '0x10' },
      { type: 'BigNumber', hex: '0x02' },
    ]
    expect(valueOf('scores', 'uint256[]', indexed)).toBe('["16","2"]')
    expect(valueOf('scores', 'uint256[]', [16n, 2n])).toBe('["16","2"]')
  })

  it('leaves an address in the case it was given', () => {
    const address = '0xABcd000000000000000000000000000000000000'
    expect(valueOf('wallet', 'address', address)).toBe(address)
  })

  it('is null when a record leaves the key out', () => {
    expect(recordFieldValue('summary', 'string', '')).toBeNull()
    expect(recordFieldValue('author_id', 'bytes32', UNFILLED)).toBeNull()
    expect(recordFieldValue('title', 'string', undefined)).toBeNull()
  })
})

describe('list relation models', () => {
  it('builds the EAS name the SDK publishes a list under', () => {
    expect(listRelationEasName('coAuthors', 'Identity')).toBe('co_author_identity_ids')
  })

  it("finds a list's key in its model, and elsewhere only when every model agrees", () => {
    const keys = listRelationKeysByModel({
      BlogPost: { properties: { coAuthors: { type: 'List', ref: 'Identity' } } },
      Page: { properties: [{ name: 'co_author', type: 'List', ref: 'Identity' }] },
    })
    expect(listRelationKeyIn(keys, 'co_author_identity_ids', 'blog_post')).toBe('co_authors')
    expect(listRelationKeyIn(keys, 'co_author_identity_ids', 'page')).toBe('co_author')
    expect(listRelationKeyIn(keys, 'co_author_identity_ids')).toBeUndefined()
    expect(listRelationKeyIn(null, 'co_author_identity_ids', 'page')).toBeUndefined()
  })
})

describe('changelogValuesEqual', () => {
  it('compares arrays by content', () => {
    expect(changelogValuesEqual(['a'], ['a'])).toBe(true)
    expect(changelogValuesEqual(['a'], ['b'])).toBe(false)
    expect(changelogValuesEqual(undefined, null)).toBe(false)
  })
})

describe('seed schema uids', () => {
  it('are exported from lite', () => {
    expect(seedSchemaModelName(seedSchemaUid('bytes32 post'), 'bytes32 post')).toBe('post')
  })
})
