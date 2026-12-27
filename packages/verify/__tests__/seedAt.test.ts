import {
  ARCHIVE_ANCHOR_SCHEMA_DEF,
  LICENSE_OFFER_SCHEMA_DEF,
  pickLatestPropertyAttestationsByRefAndSchema,
} from '@seedprotocol/eas/lite'
import { describe, expect, it } from 'vitest'

import { readAttestations, readChildren, rowProblems, ServiceError } from '../src/eas/indexer.js'
import { readSeedAt } from '../src/eas/seedAt.js'
import {
  AUTHOR,
  easRow,
  ENDPOINT,
  fakeEas,
  graphqlRow,
  OTHER,
  propertyRow,
  seedRow,
  versionRow,
} from './fixtures/eas.js'

const ids = (rows: { id: string }[]) => rows.map((row) => row.id)
const seed = seedRow({ time: 100 })
const version = versionRow(seed, { time: 110 })

describe('readSeedAt', () => {
  it('picks the head Version at asOf, and the newest without one', async () => {
    const newer = versionRow(seed, { time: 200 })
    const { fetch } = fakeEas([seed, version, newer])

    const then = await readSeedAt(ENDPOINT, seed.id, 150, { fetch })
    expect(then?.version?.id).toBe(version.id)
    expect(ids(then!.versions)).toEqual([version.id])
    expect(then?.asOf).toBe(150)

    const now = await readSeedAt(ENDPOINT, seed.id.toUpperCase().replace('0X', '0x'), undefined, { fetch })
    expect(now?.version?.id).toBe(newer.id)
    expect(ids(now!.versions)).toEqual([version.id, newer.id])
    expect(now?.asOf).toBe(200)
  })

  it('ignores a Version and a property from another attester, even when the indexer returns them', async () => {
    const title = propertyRow(version, { time: 120, values: ['Mine'] })
    const theirVersion = versionRow(seed, { time: 300, attester: OTHER })
    const theirTitle = propertyRow(version, { time: 300, values: ['Theirs'], attester: OTHER })
    const rows = [seed, version, title, theirVersion, theirTitle]

    for (const ignoreFilters of [false, true]) {
      const at = await readSeedAt(ENDPOINT, seed.id, undefined, fakeEas(rows, { ignoreFilters }))
      expect(at?.seed.id).toBe(seed.id)
      expect(ids(at!.versions)).toEqual([version.id])
      expect(ids(at!.properties)).toEqual([title.id])
      expect(ids(at!.allProperties)).toEqual([title.id])
      expect(at?.asOf).toBe(120)
    }
  })

  it('counts a property revoked after asOf as live', async () => {
    const old = propertyRow(version, { time: 120, values: ['Old'] })
    const newer = propertyRow(version, { time: 130, values: ['New'], revocationTime: 500 })
    const { fetch } = fakeEas([seed, version, old, newer])

    const before = await readSeedAt(ENDPOINT, seed.id, 400, { fetch })
    expect(before?.properties.map((p) => [p.id, p.revoked])).toEqual([[newer.id, false]])

    const after = await readSeedAt(ENDPOINT, seed.id, 500, { fetch })
    expect(after?.properties.map((p) => [p.id, p.revoked])).toEqual([[old.id, false]])
    expect(after?.allProperties.find((p) => p.id === newer.id)?.revoked).toBe(true)
  })

  it('keeps the newest revoked attestation when a property was retracted, and dates asOf by it', async () => {
    const old = propertyRow(version, { time: 120, values: ['Old'], revocationTime: 400 })
    const newer = propertyRow(version, { time: 130, values: ['New'], revocationTime: 450 })
    const at = await readSeedAt(ENDPOINT, seed.id, undefined, fakeEas([seed, version, old, newer]))
    expect(at?.properties.map((p) => [p.id, p.revoked])).toEqual([[newer.id, true]])
    expect(at?.asOf).toBe(450)
  })

  it('breaks a same-second tie as pickLatestPropertyAttestationsByRefAndSchema does, in either order', async () => {
    const rows = ['First', 'Second'].map((value) => propertyRow(version, { time: 120, values: [value] }))
    const later = propertyRow(version, { time: 121, timeCreated: 120, values: ['Later'] })
    const lowest = [...ids(rows)].sort()[0]!

    const cases: [typeof rows, string][] = [
      [rows, lowest],
      [[...rows, later], later.id],
    ]
    for (const [tied, winner] of cases) {
      for (const order of [tied, [...tied].reverse()]) {
        const at = await readSeedAt(ENDPOINT, seed.id, undefined, fakeEas([seed, version, ...order]))
        expect(ids(at!.properties)).toEqual([winner])
        expect(ids(pickLatestPropertyAttestationsByRefAndSchema(order))).toEqual([winner])
      }
    }
  })

  it('does not count a property made after asOf as current', async () => {
    const old = propertyRow(version, { time: 120, values: ['Old'] })
    const newer = propertyRow(version, { time: 300, values: ['New'] })
    const at = await readSeedAt(ENDPOINT, seed.id, 200, fakeEas([seed, version, old, newer]))
    expect(ids(at!.properties)).toEqual([old.id])
    expect(ids(at!.allProperties)).toEqual([newer.id, old.id])
  })

  it('does not take a Version revoked by asOf as the head', async () => {
    const revoked = versionRow(seed, { time: 200, revocationTime: 300 })
    const { fetch } = fakeEas([seed, version, revoked])

    const before = await readSeedAt(ENDPOINT, seed.id, 299, { fetch })
    expect(before?.version?.id).toBe(revoked.id)

    for (const asOf of [300, undefined]) {
      const after = await readSeedAt(ENDPOINT, seed.id, asOf, { fetch })
      expect(after?.version?.id).toBe(version.id)
      expect(ids(after!.versions)).toEqual([version.id, revoked.id])
    }
  })

  it('leaves bag anchors and license offers out of the properties', async () => {
    const anchor = propertyRow(version, {
      definition: ARCHIVE_ANCHOR_SCHEMA_DEF,
      values: [1, seed.id, seed.id],
      time: 300,
    })
    const offer = propertyRow(version, {
      definition: LICENSE_OFFER_SCHEMA_DEF,
      values: [seed.id, 'MIT', seed.id, 0, AUTHOR, AUTHOR, 0, 0, seed.id, AUTHOR],
      time: 310,
    })
    const at = await readSeedAt(ENDPOINT, seed.id, undefined, fakeEas([seed, version, anchor, offer]))
    expect(at?.allProperties).toEqual([])
    expect(at?.properties).toEqual([])
    expect(at?.asOf).toBe(110)
  })

  it('takes only Version attestations of the seed as Versions', async () => {
    const sidecar = easRow({ definition: 'bytes32 seedUid', values: [seed.id], refUID: seed.id, time: 300 })
    const at = await readSeedAt(ENDPOINT, seed.id, undefined, fakeEas([seed, version, sidecar]))
    expect(ids(at!.versions)).toEqual([version.id])
  })

  it('gives a Seed revoked by asOf no version and no properties', async () => {
    const revoked = seedRow({ time: 100, revocationTime: 300 })
    const itsVersion = versionRow(revoked, { time: 110 })
    const rows = [revoked, itsVersion, propertyRow(itsVersion, { time: 120 })]

    const after = await readSeedAt(ENDPOINT, revoked.id, undefined, fakeEas(rows))
    expect(after?.seed.revoked).toBe(true)
    expect(after?.version).toBeUndefined()
    expect(after?.properties).toEqual([])
    expect(after?.asOf).toBe(300)

    const before = await readSeedAt(ENDPOINT, revoked.id, 200, fakeEas(rows))
    expect(before?.seed.revoked).toBe(false)
    expect(before?.version?.id).toBe(itsVersion.id)
  })

  it('is undefined for a uid with no Seed at asOf', async () => {
    const rows = [seed, version]
    expect(await readSeedAt(ENDPOINT, `0x${'1'.repeat(64)}`, undefined, fakeEas(rows))).toBeUndefined()
    expect(await readSeedAt(ENDPOINT, seed.id, 99, fakeEas(rows))).toBeUndefined()
    // A Version has a refUID, so it isn't a Seed.
    expect(await readSeedAt(ENDPOINT, version.id, undefined, fakeEas(rows))).toBeUndefined()
    // A faulty indexer's answer for another uid isn't taken.
    const faulty = fakeEas(rows, { ignoreFilters: true })
    expect(await readSeedAt(ENDPOINT, `0x${'1'.repeat(64)}`, undefined, faulty)).toBeUndefined()
  })

  it('rejects an asOf that is not finite', async () => {
    await expect(readSeedAt(ENDPOINT, seed.id, Number.NaN, fakeEas([seed]))).rejects.toThrow(RangeError)
  })
})

describe('readChildren', () => {
  it('asks for the attester as the indexer stores it', async () => {
    const eas = fakeEas([seed, version])
    const found = await readChildren(ENDPOINT, [seed.id], AUTHOR.toLowerCase(), eas)
    expect(ids(found)).toEqual([version.id])
    expect(eas.requests[0]?.variables.where.attester).toEqual({ equals: AUTHOR })
  })

  it('makes no request without refUIDs or uids', async () => {
    const eas = fakeEas([seed, version])
    expect(await readChildren(ENDPOINT, [], AUTHOR, eas)).toEqual([])
    expect(await readAttestations(ENDPOINT, [], eas)).toEqual([])
    expect(eas.requests).toEqual([])
  })
})

describe('rowProblems', () => {
  const row = propertyRow(version, { time: 120, timeCreated: 123, values: ['Hello'] })

  it('is empty for a consistent row, in either hex case', () => {
    expect(rowProblems(row)).toEqual([])
    const upper = (hex: string) => `0x${hex.slice(2).toUpperCase()}`
    expect(
      rowProblems({
        ...row,
        id: upper(row.id),
        schemaId: upper(row.schemaId),
        refUID: upper(row.refUID),
        data: upper(row.data),
        attester: row.attester.toLowerCase(),
      }),
    ).toEqual([])
  })

  it('accepts the uid of an identical attestation made with a collision bump', () => {
    expect(rowProblems(propertyRow(version, { bump: 1 }))).toEqual([])
    expect(rowProblems(propertyRow(version, { bump: 7 }))).toEqual([])
  })

  it('reports a row whose data was altered', () => {
    const altered = propertyRow(version, { values: ['Jello'] }).data
    for (const bump of [0, 1]) {
      const original = propertyRow(version, { time: 120, bump })
      expect(rowProblems({ ...original, data: altered })).toEqual([expect.stringContaining('uid')])
    }
  })

  it('reports a row whose time was swapped for timeCreated', () => {
    expect(rowProblems({ ...row, time: row.timeCreated })).toEqual([expect.stringContaining('uid')])
  })

  it.each([
    ['attester', OTHER],
    ['recipient', OTHER],
    ['refUID', seed.id],
    ['expirationTime', 9],
    ['revocable', false],
  ] as const)('reports an altered %s', (field, value) => {
    expect(rowProblems({ ...row, [field]: value })).toEqual([expect.stringContaining('uid')])
  })

  it.each([
    ['schemaDefinition', 'string body'],
    ['schemaResolver', OTHER],
    ['schemaRevocable', false],
  ] as const)('reports an altered %s', (field, value) => {
    expect(rowProblems({ ...row, [field]: value })).toEqual([expect.stringContaining('schema')])
  })

  it('reports a field that cannot be hashed instead of throwing', () => {
    expect(rowProblems({ ...row, data: '0xzz' })).toEqual([expect.stringContaining('data')])
    expect(rowProblems({ ...row, schemaResolver: '0x00' })).toEqual([expect.stringContaining('resolver')])
  })
})

describe('indexer failures', () => {
  const answers = (response: () => Response): typeof fetch => async () => response()
  const good = graphqlRow(seed)
  const rows = (...attestations: unknown[]) => answers(() => Response.json({ data: { attestations } }))
  const aborted = AbortSignal.abort()

  it.each<[string, typeof fetch, AbortSignal?]>([
    ['a 500', answers(() => Response.json({ data: { attestations: [] } }, { status: 500 }))],
    ['a network error', async () => Promise.reject(new TypeError('fetch failed'))],
    ['a body that is not JSON', answers(() => new Response('<html>'))],
    ['a null body', answers(() => Response.json(null))],
    ['GraphQL errors', answers(() => Response.json({ errors: [{ message: 'no' }], data: { attestations: [] } }))],
    ['no attestations list', answers(() => Response.json({ data: {} }))],
    ['a row that is not an object', rows(null)],
    ['a missing field', rows({ ...good, data: undefined })],
    ['a number given as a string', rows({ ...good, time: '100' })],
    ['a negative time', rows({ ...good, revocationTime: -1 })],
    ['a boolean given as a string', rows({ ...good, revoked: 'false' })],
    ['a row without its schema', rows({ ...good, schema: null })],
    ['a schema without a definition', rows({ ...good, schema: { ...good.schema, schema: undefined } })],
    ['an aborted signal', rows(good), aborted],
  ])('throws ServiceError on %s', async (_name, fetch, signal) => {
    for (const read of [
      () => readAttestations(ENDPOINT, [seed.id], { fetch, signal }),
      () => readChildren(ENDPOINT, [seed.id], AUTHOR, { fetch, signal }),
      () => readSeedAt(ENDPOINT, seed.id, undefined, { fetch, signal }),
    ]) {
      const error = await read().then(
        () => undefined,
        (e: unknown) => e,
      )
      expect(error).toBeInstanceOf(ServiceError)
      expect((error as ServiceError).service).toBe('eas')
    }
  })
})
