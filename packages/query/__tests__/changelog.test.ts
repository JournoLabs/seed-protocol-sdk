import { describe, it, expect } from 'vitest'
import {
  applyChangelogFilters,
  buildFlatSnapshotFromProperties,
  decodePropertyAttestation,
  diffPropertyAttestations,
  diffVersionSnapshots,
  flattenPropertyAttestations,
} from '../src/changelog.js'
import { buildAssembleOptionsKey } from '../src/cache/types.js'
import type { AttestationLike, ChangelogEntry } from '../src/types.js'

function propAttestation(opts: {
  id: string
  refUID: string
  schemaId: string
  timeCreated: number
  name: string
  value: unknown
  type?: string
}): AttestationLike {
  return {
    id: opts.id,
    refUID: opts.refUID,
    schemaId: opts.schemaId,
    timeCreated: opts.timeCreated,
    decodedDataJson: JSON.stringify([
      {
        value: {
          name: opts.name,
          value: opts.value,
          type: opts.type ?? 'string',
        },
      },
    ]),
  }
}

describe('decodePropertyAttestation / buildFlatSnapshotFromProperties', () => {
  it('decodes title into snake and leaves camel same', () => {
    const att = propAttestation({
      id: 'p1',
      refUID: 'v1',
      schemaId: 'sTitle',
      timeCreated: 10,
      name: 'title',
      value: 'Hello',
    })
    const decoded = decodePropertyAttestation(att)
    expect(decoded).toEqual({
      propertyName: 'title',
      value: 'Hello',
      camelName: undefined,
    })
  })

  // Batch 16 item 22: an unfilled reference names no seed, as in records
  it('leaves out a relation holding an unfilled reference, and drops one from a list', () => {
    const placeholder = `0x${'0'.repeat(63)}2`
    const seed = `0x${'ab'.repeat(32)}`
    const single = propAttestation({ id: 'p1', refUID: 'v1', schemaId: 's', timeCreated: 10, name: 'author_id', value: placeholder, type: 'bytes32' })
    expect(decodePropertyAttestation(single)).toBeNull()
    const list = propAttestation({
      id: 'p2',
      refUID: 'v1',
      schemaId: 's',
      timeCreated: 10,
      name: 'tag_ids',
      value: [seed, placeholder],
      type: 'bytes32[]',
    })
    expect(decodePropertyAttestation(list)?.value).toEqual([seed])
  })

  // ADR 0010: the indexer gives uint8 as a number and uint256 as { type: 'BigNumber', hex }.
  it.each([
    ['uint8', 42, '42'],
    ['uint256', { type: 'BigNumber', hex: '0x68f04700' }, '1760577280'],
    ['int256', { type: 'BigNumber', hex: '-0x05' }, '-5'],
    ['string', '1.5', '1.5'],
  ])('decodes a %s value to its decimal string', (type, value, expected) => {
    const att = propAttestation({ id: 'p1', refUID: 'v1', schemaId: 's', timeCreated: 10, name: 'word_count', value, type })
    expect(decodePropertyAttestation(att)?.value).toBe(expected)
  })

  it('builds flat snapshot with camel alias for snake_case names', () => {
    const props = [
      propAttestation({
        id: 'p1',
        refUID: 'v1',
        schemaId: 'sTitle',
        timeCreated: 10,
        name: 'storage_transaction_id',
        value: 'tx123',
      }),
    ]
    const snap = buildFlatSnapshotFromProperties(props)
    expect(snap.storage_transaction_id).toBe('tx123')
    expect(snap.storageTransactionId).toBe('tx123')
  })
})

describe('one name under two schemas', () => {
  // SPEC.md "The attestation a key holds": the least timeCreated, then time, then uid.
  const older = { ...propAttestation({ id: '0xbb', refUID: 'v1', schemaId: 's1', timeCreated: 10, name: 'title', value: 'Held' }), time: 5 }
  const later = { ...propAttestation({ id: '0xaa', refUID: 'v1', schemaId: 's2', timeCreated: 10, name: 'title', value: '7', type: 'uint256' }), time: 6 }

  it.each([
    ['held first', [older, later]],
    ['held last', [later, older]],
  ])('shows the attestation with the lesser time on a timeCreated tie, %s', (_, properties) => {
    expect(buildFlatSnapshotFromProperties(properties).title).toBe('Held')
  })
})

describe('diffVersionSnapshots', () => {
  it('emits empty before for first version and all keys changed', () => {
    const entries = diffVersionSnapshots([
      { versionUid: 'v1', at: 100, data: { title: 'A' } },
    ])
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      type: 'version',
      versionUid: 'v1',
      at: 100,
      before: {},
      after: { title: 'A' },
      changedKeys: ['title'],
    })
  })

  it('diffs consecutive versions with changedKeys', () => {
    const entries = diffVersionSnapshots([
      { versionUid: 'v1', at: 100, data: { title: 'A', body: 'x' } },
      { versionUid: 'v2', at: 200, data: { title: 'B', body: 'x' } },
      {
        versionUid: 'v3',
        at: 300,
        data: { title: 'B', body: 'y', tag: 'new' },
      },
    ])
    expect(entries).toHaveLength(3)
    expect(entries[1]!.changedKeys).toEqual(['title'])
    expect(entries[1]!.before.title).toBe('A')
    expect(entries[1]!.after.title).toBe('B')
    expect(entries[2]!.changedKeys).toEqual(['body', 'tag'])
  })

  it('lists a snake_case property once, not again under its camelCase alias', () => {
    const snapshot = (value: string) =>
      buildFlatSnapshotFromProperties([
        propAttestation({ id: 'p', refUID: 'v', schemaId: 's', timeCreated: 1, name: 'date_published', value }),
      ])
    const entries = diffVersionSnapshots([
      { versionUid: 'v1', at: 100, data: snapshot('2026-01-01') },
      { versionUid: 'v2', at: 200, data: snapshot('2026-02-01') },
    ])
    expect(entries[0]!.changedKeys).toEqual(['date_published'])
    expect(entries[1]!.changedKeys).toEqual(['date_published'])
    expect(entries[1]!.after.datePublished).toBe('2026-02-01')
  })
})

describe('diffVersionSnapshots with a real camelCase property beside a snake_case one', () => {
  const snapshot = (at: number, snake: string, camel: string) =>
    flattenPropertyAttestations([
      propAttestation({ id: `a${at}`, refUID: 'v', schemaId: 's1', timeCreated: at, name: 'foo_bar', value: snake }),
      propAttestation({ id: `b${at}`, refUID: 'v', schemaId: 's2', timeCreated: at, name: 'fooBar', value: camel }),
    ])

  it('reports both when both changed', () => {
    const entries = diffVersionSnapshots([
      { versionUid: 'v1', at: 100, ...snapshot(100, 'a', 'x') },
      { versionUid: 'v2', at: 200, ...snapshot(200, 'b', 'y') },
    ])
    expect(entries[0]!.changedKeys).toEqual(['fooBar', 'foo_bar'])
    expect(entries[1]!.changedKeys).toEqual(['fooBar', 'foo_bar'])
    expect(entries[1]!.after).toMatchObject({ foo_bar: 'b', fooBar: 'y' })
  })

  it('reports only fooBar when only fooBar changed', () => {
    const entries = diffVersionSnapshots([
      { versionUid: 'v1', at: 100, ...snapshot(100, 'a', 'x') },
      { versionUid: 'v2', at: 200, ...snapshot(200, 'a', 'y') },
    ])
    expect(entries[1]!.changedKeys).toEqual(['fooBar'])
  })

  it('reports fooBar when a real fooBar appears after a version with only foo_bar', () => {
    const only = flattenPropertyAttestations([
      propAttestation({ id: 'a1', refUID: 'v', schemaId: 's1', timeCreated: 100, name: 'foo_bar', value: 'a' }),
    ])
    const entries = diffVersionSnapshots([
      { versionUid: 'v1', at: 100, ...only },
      { versionUid: 'v2', at: 200, ...snapshot(200, 'a', 'x') },
    ])
    expect(entries[1]!.changedKeys).toEqual(['fooBar'])
  })

  it('reports both when both changed to the same value', () => {
    const entries = diffVersionSnapshots([
      { versionUid: 'v1', at: 100, ...snapshot(100, 'a', 'x') },
      { versionUid: 'v2', at: 200, ...snapshot(200, 'z', 'z') },
    ])
    expect(entries[1]!.changedKeys).toEqual(['fooBar', 'foo_bar'])
  })
})

describe('diffPropertyAttestations', () => {
  it('emits one entry per property update ordered by time', () => {
    const props = [
      propAttestation({
        id: 'a1',
        refUID: 'v1',
        schemaId: 'sTitle',
        timeCreated: 10,
        name: 'title',
        value: 'A',
      }),
      propAttestation({
        id: 'a2',
        refUID: 'v1',
        schemaId: 'sBody',
        timeCreated: 20,
        name: 'body',
        value: 'B',
      }),
      propAttestation({
        id: 'a3',
        refUID: 'v2',
        schemaId: 'sTitle',
        timeCreated: 30,
        name: 'title',
        value: 'C',
      }),
    ]
    const entries = diffPropertyAttestations(props)
    expect(entries).toHaveLength(3)
    expect(entries[0]).toMatchObject({
      type: 'property',
      property: 'title',
      previousValue: undefined,
      nextValue: 'A',
      versionUid: 'v1',
    })
    expect(entries[1]).toMatchObject({
      property: 'body',
      nextValue: 'B',
    })
    expect(entries[2]).toMatchObject({
      property: 'title',
      previousValue: 'A',
      nextValue: 'C',
      versionUid: 'v2',
    })
  })
})

describe('applyChangelogFilters', () => {
  const entries: ChangelogEntry[] = [
    {
      type: 'version',
      at: 100,
      versionUid: 'v1',
      before: {},
      after: { title: 'A' },
      changedKeys: ['title'],
    },
    {
      type: 'version',
      at: 200,
      versionUid: 'v2',
      before: { title: 'A' },
      after: { title: 'B' },
      changedKeys: ['title'],
    },
    {
      type: 'version',
      at: 300,
      versionUid: 'v3',
      before: { title: 'B' },
      after: { title: 'C' },
      changedKeys: ['title'],
    },
  ]

  it('filters by since inclusive', () => {
    const out = applyChangelogFilters(entries, { since: 200 })
    expect(out.map((e) => e.versionUid)).toEqual(['v2', 'v3'])
  })

  it('keeps newest limit entries in chronological order', () => {
    const out = applyChangelogFilters(entries, { limit: 2 })
    expect(out.map((e) => e.versionUid)).toEqual(['v2', 'v3'])
  })

  it('combines since and limit', () => {
    const out = applyChangelogFilters(entries, { since: 100, limit: 1 })
    expect(out.map((e) => e.versionUid)).toEqual(['v3'])
  })
})

describe('buildAssembleOptionsKey changelog fingerprint', () => {
  it('preserves e8-h1 for default data include', () => {
    expect(buildAssembleOptionsKey()).toBe('e8-h1')
    expect(buildAssembleOptionsKey({ include: 'data' })).toBe('e8-h1')
    expect(buildAssembleOptionsKey({ include: 'data', changelog: {} })).toBe(
      'e8-h1',
    )
  })

  it('isolates data+changelog from data-only', () => {
    const withCl = buildAssembleOptionsKey({
      include: 'data+changelog',
    })
    expect(withCl).toBe('e8-h1-i1-gv-s0-l0')
    expect(withCl).not.toBe(buildAssembleOptionsKey())
  })

  it('encodes property granularity, since, limit', () => {
    expect(
      buildAssembleOptionsKey({
        include: 'changelog',
        relations: 'expand',
        hydrateStorage: false,
        changelog: {
          granularity: 'property',
          since: 1700000000,
          limit: 50,
        },
      }),
    ).toBe('e8-h0-i2-gp-s1700000000-l50')
  })
})
