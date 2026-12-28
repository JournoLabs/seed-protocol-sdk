import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/bootstrap.js', () => ({
  initializeQueryPlatform: vi.fn().mockResolvedValue(undefined),
}))

import { assembleSeeds } from '../src/assembleSeeds'
import { buildAssembleOptionsKey } from '../src/cache/index'
import { buildFlatSnapshotFromProperties, decodePropertyAttestation } from '../src/changelog'
import { listedModelNames, modelListRelationKey, setQueryModels, type QueryModels } from '../src/queryModels'
import type { QueryDataSource } from '../src/source/types'
import type { AttestationLike } from '../src/types'

const POST = '0x' + 'a'.repeat(64)
const POST_V = '0x' + 'b'.repeat(64)
const PERSON = '0x' + 'c'.repeat(64)
const CLIP = '0x' + 'd'.repeat(64)

const prop = (id: string, name: string, value: unknown, type: string): AttestationLike => ({
  id,
  refUID: POST_V,
  schemaId: `0xschema-${name}`,
  timeCreated: 20,
  decodedDataJson: JSON.stringify([{ value: { name, value, type } }]),
})

const coAuthors = prop('0xp1', 'co_author_identity_ids', [PERSON], 'bytes32[]')
const featured = prop('0xp2', 'featured_portfolio_clip_ids', [CLIP], 'bytes32[]')
const tags = prop('0xp3', 'tag_identity_ids', [PERSON], 'bytes32[]')

const source: QueryDataSource = {
  kind: 'local',
  getSeedByUid: async () => null,
  listSeedsBySchemaName: async () => [],
  listSeedsBySchemaNameForMonth: async () => [],
  getVersionsForSeed: async () => [],
  getVersionsForSeeds: async (uids) =>
    uids.includes(POST) ? [{ id: POST_V, refUID: POST, schemaId: '0xv', timeCreated: 11, decodedDataJson: '' }] : [],
  getPropertiesForVersionUids: async (uids) => (uids.includes(POST_V) ? [coAuthors, featured, tags] : []),
  getSeedsByUids: async () => [],
}

const postSeed: AttestationLike = {
  id: POST,
  refUID: '0x0',
  schemaId: '0xseed',
  timeCreated: 10,
  decodedDataJson: '',
  schema: { schemaNames: [{ name: 'blog_post' }] },
}

// As a schema file has them: `ref`, and the older `items.model`
const models: QueryModels = {
  BlogPost: {
    properties: {
      title: { type: 'Text' },
      coAuthors: { type: 'List', refValueType: 'Relation', ref: 'Identity' },
      featured: { type: 'List', items: { model: 'PortfolioClip' } },
    },
  },
}

const assemble = async (relations: 'expand' | 'uids') =>
  (await assembleSeeds('blog_post', [postSeed], { relations, hydrateStorage: false }, source))[0]!.data

afterEach(() => setQueryModels(null))

describe('List relation keys from the schema models', () => {
  it.each(['expand', 'uids'] as const)("'%s' returns each list under its schema key", async (relations) => {
    setQueryModels(models)
    const data = await assemble(relations)
    expect(data).toMatchObject({ co_authors: [PERSON], coAuthors: [PERSON], featured: [CLIP] })
    for (const parsed of ['cos', 'featureds', 'co_author_identity_ids', 'featured_portfolio_clip_ids']) {
      expect(data).not.toHaveProperty(parsed)
    }
    // A list the models don't name keeps the parse
    expect(data.tags).toEqual([PERSON])
  })

  it('reads models and properties written as arrays', async () => {
    const asArrays: QueryModels = Object.entries(models as Record<string, { properties: object }>).map(([name, model]) => ({
      name,
      properties: Object.entries(model.properties).map(([propertyName, property]) => ({ name: propertyName, ...property })),
    }))
    setQueryModels(asArrays)
    const key = buildAssembleOptionsKey({ relations: 'uids' })
    expect(await assemble('uids')).toMatchObject({ coAuthors: [PERSON], featured: [CLIP] })
    setQueryModels(models)
    expect(buildAssembleOptionsKey({ relations: 'uids' })).toBe(key)
  })

  it('without models, keeps the first word, plural', async () => {
    expect(await assemble('uids')).toMatchObject({ cos: [PERSON], featureds: [CLIP] })
  })

  it('names lists the same way in changelog entries', () => {
    setQueryModels(models)
    expect(decodePropertyAttestation(coAuthors, 'blog_post')).toMatchObject({
      propertyName: 'co_authors',
      camelName: 'coAuthors',
    })
    // With no model, a key every model agrees on
    expect(decodePropertyAttestation(featured)).toMatchObject({ propertyName: 'featured' })
  })

  it('puts the models in the cache key, and drops them when cleared', () => {
    const plain = buildAssembleOptionsKey({ relations: 'uids' })
    setQueryModels(models)
    const withModels = buildAssembleOptionsKey({ relations: 'uids' })
    expect(withModels).toMatch(/^e9-h1-m[0-9a-f]{8}$/)
    setQueryModels({ BlogPost: { properties: { coAuthors: { type: 'List', ref: 'Person' } } } })
    expect(buildAssembleOptionsKey({ relations: 'uids' })).not.toBe(withModels)
    setQueryModels(null)
    expect(buildAssembleOptionsKey({ relations: 'uids' })).toBe(plain)
  })
})

describe('a renamed model (ADR 0043)', () => {
  const WRITER = '0x' + 'e'.repeat(64)
  const renamedModels: QueryModels = {
    Writer: { previousNames: ['Author'], properties: { books: { type: 'List', ref: 'Book' } } },
    Book: { previousNames: ['BlogPost'], properties: { authors: { type: 'List', ref: 'Writer' } } },
  }
  const before = prop('0xq1', 'author_author_ids', [PERSON], 'bytes32[]')
  const after = { ...prop('0xq2', 'author_writer_ids', [WRITER], 'bytes32[]'), timeCreated: 30 }
  const emptied = { ...prop('0xq3', 'author_writer_ids', [], 'bytes32[]'), timeCreated: 30 }
  const read = async (properties: AttestationLike[]) =>
    (
      await assembleSeeds('blog_post', [postSeed], { relations: 'uids', hydrateStorage: false }, {
        ...source,
        getPropertiesForVersionUids: async () => properties,
      })
    )[0]!.data

  it('reads a List under any name its related model had, on a Seed under any name its own had', async () => {
    setQueryModels(renamedModels)
    expect((await read([before])).authors).toEqual([PERSON])
    expect((await read([after])).authors).toEqual([WRITER])
  })

  it.each([
    ['newest first', [after, before]],
    ['oldest first', [before, after]],
  ])('takes the newest of a Version attested under both, %s', async (_order, properties) => {
    setQueryModels(renamedModels)
    expect((await read(properties)).authors).toEqual([WRITER])
    // Both names parse to `authors` without models too
    setQueryModels(null)
    expect((await read(properties)).authors).toEqual([WRITER])
  })

  it('reads a List emptied under the new name as empty', async () => {
    setQueryModels(renamedModels)
    expect((await read([emptied, before])).authors).toEqual([])
  })

  it('takes the newest in changelog snapshots', () => {
    setQueryModels(renamedModels)
    expect(buildFlatSnapshotFromProperties([after, before], 'blog_post')).toMatchObject({ authors: [WRITER] })
  })

  it("gives a List's current name to that List when it was another's earlier one", () => {
    setQueryModels({
      Post: {
        properties: { leads: { type: 'List', ref: 'Person' }, leadUsers: { type: 'List', ref: 'Person' } },
      },
      Person: { previousNames: ['UserPerson'], properties: {} },
    })
    expect(modelListRelationKey('lead_user_person_ids', 'post')).toBe('lead_users')
  })

  it('names the listing, by any of its names, unless another model has it now', () => {
    setQueryModels({ ...(renamedModels as object), Editor: { previousNames: ['Book', 'Reviewer'], properties: {} } } as QueryModels)
    const writer = { current: 'writer', earlier: ['author'] }
    expect(listedModelNames('Writer')).toEqual(writer)
    expect(listedModelNames('author')).toEqual(writer)
    expect(listedModelNames('Editor')).toEqual({ current: 'editor', earlier: ['reviewer'] })
    expect(listedModelNames('Book').current).toBe('book')
    expect(listedModelNames('SomethingElse')).toEqual({ current: 'something_else', earlier: [] })
    setQueryModels(null)
    expect(listedModelNames('Writer')).toEqual({ current: 'writer', earlier: [] })
  })

  it('puts earlier names in the cache key, also for models without Lists', () => {
    const key = () => buildAssembleOptionsKey({ relations: 'uids' })
    const plain = key()
    setQueryModels({ Writer: { previousNames: ['Author'], properties: {} } })
    const renamedOnce = key()
    expect(renamedOnce).not.toBe(plain)
    setQueryModels({ Writer: { previousNames: ['Author', 'Scribe'], properties: {} } })
    expect(key()).not.toBe(renamedOnce)
  })
})
