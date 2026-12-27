/**
 * Every value query assembles must verify. One set of attestations, with real uids and encoded
 * data, is read by `getSeed` and by `verifySeed`; a change to assembly that
 * `@seedprotocol/verify` doesn't follow fails here.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { decodeEasData } from '@seedprotocol/eas/lite'
import { verifySeed } from '@seedprotocol/verify'

vi.mock('../src/bootstrap.js', () => ({
  initializeQueryPlatform: vi.fn().mockResolvedValue(undefined),
}))

import {
  AUTHOR,
  ENDPOINT,
  type EasRowFields,
  fakeEas,
  OTHER,
  propertyRow,
  seedRow,
  versionRow,
} from '../../verify/__tests__/fixtures/eas'
import { dataItem, utf8 } from '../../verify/__tests__/fixtures/dataItem'
import { fakeNetwork } from '../../verify/__tests__/fixtures/network'
import {
  assembleSeeds,
  clearLocalQuerySource,
  getSeed,
  registerLocalQuerySource,
  setQueryModels,
  type QueryDataSource,
  type QueryModels,
} from '../src/index'
import type { AttestationLike } from '../src/types'

const uid = (tag: string) => '0x' + tag.repeat(32)
const IDENTITY_A = uid('a1')
const IDENTITY_B = uid('a2')
const CLIP = uid('c1')
const HTML_SEED = uid('d1')
const ZERO = uid('00')
/** A reference slot the publish contract never filled. */
const UNFILLED = '0x' + '0'.repeat(63) + '2'
/** After every attestation and revocation below. */
const AS_OF = 10_000

const seed = seedRow({ time: 100 })
const first = versionRow(seed, { time: 110 })
const head = versionRow(seed, { time: 200 })

const property = (definition: string, value: unknown, time: number, fields: EasRowFields = {}) =>
  propertyRow(head, { definition, values: [value], time, ...fields })

/** Two attestations of one schema at one second: the greater `time` wins, else the lower uid. */
const ties = [
  property('string slug', 'earlier-time', 240, { timeCreated: 242 }),
  property('string slug', 'later-time', 241, { timeCreated: 242 }),
  property('string excerpt', 'one', 250),
  property('string excerpt', 'two', 250),
]
const excerpt = ties.slice(2).sort((a, b) => a.id.localeCompare(b.id))[0]!

const properties = [
  propertyRow(first, { values: ['First'], time: 111 }),
  property('string title', 'Replaced', 201),
  property('string title', 'Second', 210),
  property('string title', 'Not the attester', 220, { attester: OTHER }),
  property('bool is_pinned', true, 202),
  property('bool is_hidden', false, 202),
  property('uint256 published_at', 1_766_800_000n, 202),
  property('uint8 stars', 4n, 202),
  property('uint256[] word_counts', [16n, 2n], 202),
  property('string[] keywords', ['eas', 'arweave'], 202),
  property('address payee', AUTHOR, 202),
  property('string external_id', 'ext-42', 202),
  property('bytes32 author_identity_id', IDENTITY_A, 202),
  property('bytes32 html', HTML_SEED, 202),
  property('bytes32[] co_author_identity_ids', [IDENTITY_A, UNFILLED, IDENTITY_B], 202),
  property('bytes32[] featured_portfolio_clip_ids', [CLIP], 202),
  // No key: removed values and unfilled references.
  property('string summary', '', 203),
  property('string subtitle', 'Gone', 204),
  property('string subtitle', '', 230),
  property('bytes32 reviewer_id', ZERO, 203),
  property('bytes32 cover_image_id', UNFILLED, 203),
  property('string note', 'Retracted', 204, { revocationTime: 300 }),
  // A revoked newer value leaves the older one current.
  property('string headline', 'Kept', 205),
  property('string headline', 'Withdrawn', 260, { revocationTime: 300 }),
  // One field name under two schemas.
  property('string rating', 'four', 260),
  property('uint8 rating', 5n, 270),
  property('string score', '', 261),
  property('uint8 score', 7n, 271),
  ...ties,
]

const rows = [seed, first, head, ...properties]

/** The indexer's JSON for a decoded value: integers come as `{ type: 'BigNumber', hex }`. */
const indexed = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(indexed)
  if (typeof value !== 'bigint') return value
  return { type: 'BigNumber', hex: `0x${value.toString(16)}` }
}

const toQueryRow = (row: (typeof rows)[number]): AttestationLike => ({
  id: row.id,
  refUID: row.refUID,
  schemaId: row.schemaId,
  time: row.time,
  timeCreated: row.timeCreated,
  attester: row.attester,
  revoked: row.revoked,
  decodedDataJson: JSON.stringify(
    decodeEasData(row.schemaDefinition, row.data).map(({ name, type, value }) => ({
      name,
      type,
      value: { name, type, value: indexed(value) },
    })),
  ),
}) as AttestationLike

/** Newest first, as EAS lists. Rows of one second come reversed from the order verify gets them in. */
const listed = (refUIDs: string[]) =>
  [...rows]
    .reverse()
    .filter((row) => refUIDs.includes(row.refUID))
    .sort((a, b) => b.timeCreated - a.timeCreated)
    .map(toQueryRow)

const querySeed = { ...toQueryRow(seed), schema: { schemaNames: [{ name: 'post' }] } }

beforeAll(() =>
  registerLocalQuerySource({
    kind: 'local',
    getSeedByUid: async (id) => (id === seed.id ? querySeed : null),
    getSeedsByUids: async (ids) => (ids.includes(seed.id) ? [querySeed] : []),
    listSeedsBySchemaName: async () => [],
    listSeedsBySchemaNameForMonth: async () => [],
    getVersionsForSeed: async (id) => listed([id]),
    getVersionsForSeeds: async (ids) => listed(ids),
    getPropertiesForVersionUids: async (ids) => listed(ids),
  }),
)
afterAll(() => {
  clearLocalQuerySource()
  setQueryModels(null)
})

const models: QueryModels = {
  Post: {
    properties: {
      coAuthors: { type: 'List', ref: 'Identity' },
      featured: { type: 'List', ref: 'PortfolioClip' },
    },
  },
}

const scalars = {
  title: 'Second',
  is_pinned: 'true',
  is_hidden: 'false',
  published_at: '1766800000',
  stars: '4',
  word_counts: '["16","2"]',
  keywords: '["eas","arweave"]',
  payee: AUTHOR,
  external_id: 'ext-42',
  author_identity: IDENTITY_A,
  html: HTML_SEED,
  headline: 'Kept',
  rating: 'four',
  score: '7',
  slug: 'later-time',
  excerpt: decodeEasData(excerpt.schemaDefinition, excerpt.data)[0]!.value,
}
const aliases = {
  isPinned: 'true',
  isHidden: 'false',
  publishedAt: '1766800000',
  wordCounts: '["16","2"]',
  externalId: 'ext-42',
  authorIdentity: IDENTITY_A,
}
const metadata = ['seedUid', 'SeedUid', 'versionUid', 'attester', 'Attester', 'timeCreated']

const coAuthors = [IDENTITY_A, IDENTITY_B]

describe.each([
  { name: 'with models', models, lists: { co_authors: coAuthors, coAuthors, featured: [CLIP] } },
  { name: 'without models', models: undefined, lists: { cos: coAuthors, featureds: [CLIP] } },
])('query and verify agree $name', (given) => {
  it('passes every value of the record getSeed returns, and finds none left out', async () => {
    setQueryModels(given.models ?? null)
    const record = (await getSeed(seed.id, { source: 'local', relations: 'uids', hydrateStorage: false }))!
    const expected = { ...scalars, ...aliases, ...given.lists }
    const data = Object.fromEntries(Object.entries(record.data).filter(([key]) => !metadata.includes(key)))
    expect(data).toEqual(expected)

    const eas = fakeEas(rows)
    const result = await verifySeed(record, {
      asOf: AS_OF,
      models: given.models,
      easEndpoint: ENDPOINT,
      fetch: eas.fetch,
    })

    const items = result.values.items!.map(({ key, status }) => `${key}: ${status}`).sort()
    expect(items).toEqual(Object.keys(expected).map((key) => `${key}: passed`).sort())
    expect(result.values.status).toBe('passed')
    expect(result.attestations.status).toBe('passed')
  })
})

/** An expanded related object and an Html body read from a gateway, as a page shows them. */
describe('query and verify agree on an expanded record with its body hydrated', () => {
  const image = 'i'.repeat(43)
  // A link query re-hosts onto its own first gateway.
  const body = dataItem(utf8(`<p>A post</p><img src="https://ar.seedprotocol.io/raw/${image}">`), {
    tags: [{ name: 'Content-Type', value: 'text/html' }],
  })
  const storage = seedRow({ definition: 'bytes32 html', time: 300 })
  const storageVersion = versionRow(storage, { time: 310 })
  const txId = propertyRow(storageVersion, {
    definition: 'string storage_transaction_id',
    values: [body.txId],
    time: 320,
  })
  const identity = seedRow({ definition: 'bytes32 identity', time: 300 })
  const identityVersion = versionRow(identity, { time: 310 })
  const identityName = propertyRow(identityVersion, { definition: 'string name', values: ['Ada'], time: 320 })
  const article = seedRow({ time: 300 })
  const version = versionRow(article, { time: 310 })
  const properties = [
    propertyRow(version, { values: ['Hydrated'], time: 320 }),
    propertyRow(version, { definition: 'bytes32 author_id', values: [identity.id], time: 320 }),
    propertyRow(version, { definition: 'bytes32 html', values: [storage.id], time: 320 }),
  ]
  const all = [article, version, ...properties, storage, storageVersion, txId, identity, identityVersion, identityName]

  const querySeeds = [
    { seed: article, name: 'post' },
    { seed: storage, name: 'html' },
    { seed: identity, name: 'identity' },
  ].map(({ seed, name }) => ({ ...toQueryRow(seed), schema: { schemaNames: [{ name }] } }))
  const children = (refUIDs: string[]) =>
    all.filter((row) => refUIDs.includes(row.refUID)).map(toQueryRow)

  const network = fakeNetwork(all, [body])
  const source: QueryDataSource = {
    kind: 'local',
    getSeedByUid: async (id) => querySeeds.find((s) => s.id === id) ?? null,
    getSeedsByUids: async (ids) => querySeeds.filter((s) => ids.includes(s.id)),
    listSeedsBySchemaName: async () => [],
    listSeedsBySchemaNameForMonth: async () => [],
    getVersionsForSeed: async (id) => children([id]),
    getVersionsForSeeds: async (ids) => children(ids),
    getPropertiesForVersionUids: async (ids) => children(ids),
  }

  beforeAll(() => {
    vi.stubGlobal('fetch', network.fetch)
    registerLocalQuerySource(source)
  })
  afterAll(() => vi.unstubAllGlobals())

  it('passes every value, the body and the related object', async () => {
    setQueryModels(null)
    const record = (await getSeed(article.id, { source: 'local', relations: 'expand', hydrateStorage: true }))!
    expect(record.data.html).toContain('<p>A post</p>')
    expect(record.data.author).toMatchObject({ seedUid: identity.id, name: 'Ada' })

    const result = await verifySeed(record, { asOf: AS_OF, easEndpoint: ENDPOINT, fetch: network.fetch })

    const data = Object.keys(record.data).filter((key) => ![...metadata, '_feedFieldStorageModels'].includes(key))
    const items = result.values.items!.map(({ key, status }) => `${key}: ${status}`).sort()
    expect(items).toEqual(data.map((key) => `${key}: passed`).sort())
    expect(result.values.status).toBe('passed')
    expect(result.attestations.status).toBe('passed')
    expect(result.storage.status).toBe('passed')
    const related = result.related.author!
    expect(related.values.status).toBe('passed')
    expect(related.attestations.status).toBe('passed')
    expect(related.values.items!.filter((i) => i.status !== 'passed')).toEqual([])
  })

  it('passes a record read from EAS, whose related object carries readAt', async () => {
    setQueryModels(null)
    const [record] = await assembleSeeds('post', [querySeeds[0]!], {}, { ...source, kind: 'remote' })
    expect(record!.data.author).toMatchObject({ readAt: expect.any(Number) })

    const result = await verifySeed(record!, { asOf: AS_OF, easEndpoint: ENDPOINT, fetch: network.fetch })

    expect(result.values.status).toBe('passed')
    expect(result.related.author!.values.items!.filter((i) => i.status !== 'passed')).toEqual([])
  })
})
