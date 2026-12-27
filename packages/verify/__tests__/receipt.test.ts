import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import type { IndexerRow } from '../src/eas/indexer.js'
import { parseReceipt, readReceipt, ReceiptError, type SeedReceipt } from '../src/receipt.js'
import { seedVerificationState } from '../src/state.js'
import type { SeedVerification, VerifyOptions } from '../src/types.js'
import { verifyReceipt } from '../src/verifyReceipt.js'
import { dataItem, utf8 } from './fixtures/dataItem.js'
import { AUTHOR, type EasRowFields, ENDPOINT, OTHER, propertyRow, seedRow, versionRow, ZERO_UID } from './fixtures/eas.js'
import { fakeNetwork, type Item, type Outages } from './fixtures/network.js'

const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

const storageSeed = (tx: string, fields: EasRowFields = {}, definition = 'string storage_transaction_id') => {
  const seed = seedRow({ definition: 'bytes32 html', time: 100, ...fields })
  const version = versionRow(seed, { time: 110, attester: fields.attester })
  const property = propertyRow(version, { definition, values: [tx], time: 120, attester: fields.attester })
  return { seed, version, property, rows: [seed, version, property] }
}

const BODY = utf8('<p>A post</p>')
const post = dataItem(BODY)
const html = storageSeed(post.txId)

const identity = (name: string) => {
  const seed = seedRow({ definition: 'bytes32 identity', time: 100, values: [ZERO_UID], bump: name === 'other' ? 1 : 0 })
  const version = versionRow(seed, { time: 110 })
  const property = propertyRow(version, { definition: 'string name', values: [name], time: 120 })
  return { seed, version, property, rows: [seed, version, property] }
}
const author = identity('Ada')
const stranger = identity('other')

const seed = seedRow({ time: 100 })
const version = versionRow(seed, { time: 110 })
const title = propertyRow(version, { time: 120, values: ['Hello'] })
const body = propertyRow(version, { definition: 'bytes32 html', values: [html.seed.id], time: 120 })
const authors = propertyRow(version, {
  definition: 'bytes32[] co_author_identity_ids',
  values: [[author.seed.id]],
  time: 120,
})
const ROWS = [seed, version, title, body, authors, ...html.rows, ...author.rows, ...stranger.rows]

const storage = { key: 'html', uid: html.property.id, storageSeedUid: html.seed.id, txId: post.txId, sha256: hash(BODY) }
const related = { key: 'co_authors', seedUid: author.seed.id, versionUid: author.version.id, asOf: 1000 }
const receipt = (changes: Partial<SeedReceipt> = {}): SeedReceipt => ({
  v: 1,
  chainId: 11155420,
  seedUid: seed.id,
  versionUid: version.id,
  asOf: 1000,
  properties: [{ key: 'title', easName: 'title', uid: title.id }],
  storage: [storage],
  related: [related],
  ...changes,
})

type World = Outages & { rows?: IndexerRow[]; items?: Item[] }

const run = (subject = receipt(), { rows = ROWS, items = [post], ...outages }: World = {}, options: VerifyOptions = {}) =>
  verifyReceipt(subject, {
    easEndpoint: ENDPOINT,
    fetch: fakeNetwork(rows, items, outages).fetch,
    ...options,
  })

const statuses = ({ attestations, values, storage, currency, revocation }: SeedVerification) => ({
  attestations: attestations.status,
  values: values.status,
  storage: storage.status,
  currency: currency.status,
  revocation: revocation.status,
})
const PASSED = {
  attestations: 'passed',
  values: 'passed',
  storage: 'passed',
  currency: 'passed',
  // No rpcUrl: the indexer alone doesn't confirm it.
  revocation: 'not_checked',
}
const item = (result: SeedVerification, check: 'values' | 'storage' | 'attestations', key: string) =>
  result[check].items?.find((i) => i.key === key)
const claim = (row: IndexerRow, key = 'title', easName = key) => receipt({ properties: [{ key, easName, uid: row.id }] })

describe('parseReceipt', () => {
  it('returns a receipt, dropping fields it does not define', () => {
    expect(parseReceipt({ ...receipt(), extra: true })).toEqual(receipt())
  })

  it.each([
    ['seedUid', { seedUid: undefined }],
    ['v', { v: 2 }],
    ['chainId', { chainId: '1' }],
    ['asOf', { asOf: 1.5 }],
    ['versionUid', { versionUid: version.id.toUpperCase().replace('0X', '0x') }],
    ['properties', { properties: {} }],
    ['properties[0].easName', { properties: [{ key: 'title', uid: title.id }] }],
    ['storage[0].sha256', { storage: [{ ...storage, sha256: 'AB'.repeat(32) }] }],
    ['storage[0].txId', { storage: [{ ...storage, txId: '../raw' }] }],
    ['related[0].asOf', { related: [{ ...related, asOf: -1 }] }],
  ])('throws a ReceiptError naming %s', (path, changes) => {
    const parse = () => parseReceipt({ ...receipt(), ...changes })
    expect(parse).toThrow(ReceiptError)
    expect(parse).toThrow(expect.objectContaining({ path }))
  })

  it('throws for a value that is not an object', () => {
    expect(() => parseReceipt(null)).toThrow(ReceiptError)
  })
})

describe('readReceipt', () => {
  const stub = (...texts: string[]) => {
    const selectors: string[] = []
    const source = {
      querySelectorAll: (selector: string) => {
        selectors.push(selector)
        return texts.map((textContent) => ({ textContent }))
      },
    } as unknown as Document
    return { source, selectors }
  }

  it('reads every receipt block of a document', () => {
    const { source, selectors } = stub(JSON.stringify(receipt()), JSON.stringify(receipt({ asOf: 2000 })))
    expect(readReceipt(source).map((r) => r.asOf)).toEqual([1000, 2000])
    expect(selectors).toEqual(['script[type="application/seed-receipt+json"]'])
  })

  it('reads one JSON string', () => {
    expect(readReceipt(JSON.stringify(receipt()))).toEqual([receipt()])
  })

  it.each(['{', '{"v":2}'])('names the block that is %s', (text) => {
    const { source } = stub(JSON.stringify(receipt()), text)
    expect(() => readReceipt(source)).toThrow(/block 1/)
    expect(() => readReceipt(source)).toThrow(ReceiptError)
  })
})

describe('verifyReceipt', () => {
  it('passes a receipt whose claims hold', async () => {
    const result = await run()
    expect(statuses(result)).toEqual(PASSED)
    expect(result).toMatchObject({ seedUid: seed.id, versionUid: version.id, attester: AUTHOR, asOf: 1000 })
    expect(item(result, 'values', 'title')).toEqual({ key: 'title', status: 'passed', uid: title.id })
    expect(item(result, 'storage', 'html')).toMatchObject({ status: 'passed', uid: html.property.id })
    expect(statuses(result.related['co_authors[0]']!)).toEqual(PASSED)
  })

  it("uses the receipt's chain over the chainId option", async () => {
    const result = await run(receipt(), {}, { chainId: 1 })
    expect(result.chainId).toBe(11155420)
    expect(statuses(result)).toEqual(PASSED)
  })

  it('checks nothing on an unknown chain without an EAS endpoint', async () => {
    const result = await run(receipt({ chainId: 999 }), {}, { chainId: 11155420, easEndpoint: undefined })
    expect(statuses(result)).toEqual({
      attestations: 'not_checked',
      values: 'not_checked',
      storage: 'not_checked',
      currency: 'not_checked',
      revocation: 'not_checked',
    })
  })

  describe('property claims', () => {
    const newer = propertyRow(version, { time: 500, values: ['Newer'] })
    const rows = [...ROWS, newer]

    it('fails values for a uid already superseded at asOf', async () => {
      const result = await run(receipt(), { rows })
      expect(item(result, 'values', 'title')).toMatchObject({ status: 'failed', uid: title.id })
      expect(result.values.status).toBe('failed')
    })

    it('passes values and fails currency for a uid superseded after asOf', async () => {
      const result = await run(receipt({ asOf: 400 }), { rows })
      expect(statuses(result)).toEqual({ ...PASSED, currency: 'failed' })
      expect(result.currency.changed).toContain('title')
    })

    it('fails a claim for a property first attested after asOf', async () => {
      const result = await run(claim(newer), { rows: [...ROWS, newer] })
      expect(result.values.status).toBe('passed')
      const early = await run({ ...claim(newer), asOf: 400 }, { rows })
      expect(item(early, 'values', 'title')).toMatchObject({ status: 'failed' })
    })

    it.each([
      ['an easName the attestation does not have', claim(title, 'title', 'subtitle')],
      ['a key the attestation is not held under', claim(title, 'subtitle', 'title')],
    ])('fails values for %s', async (_, subject) => {
      const result = await run(subject)
      expect(result.values.status).toBe('failed')
    })

    it.each(['co_authors', 'coAuthors', 'cos'])('accepts the List relation key %s', async (key) => {
      const result = await run(claim(authors, key, 'co_author_identity_ids'))
      expect(item(result, 'values', key)).toMatchObject({ status: 'passed' })
    })

    it('refuses another List relation key', async () => {
      const result = await run(claim(authors, 'editors', 'co_author_identity_ids'))
      expect(item(result, 'values', 'editors')).toMatchObject({ status: 'failed' })
    })

    it('fails attestations for a uid from another attester', async () => {
      const foreign = propertyRow(version, { time: 130, values: ['Forged'], attester: OTHER })
      const result = await run(claim(foreign), { rows: [...ROWS, foreign] })
      expect(result.attestations.status).toBe('failed')
      expect(result.attestations.items).toContainEqual(expect.objectContaining({ uid: foreign.id, status: 'failed' }))
      expect(result.values.status).toBe('failed')
    })

    it('fails attestations for a property of another Version', async () => {
      const result = await run(claim(author.property, 'name'))
      expect(result.attestations.status).toBe('failed')
    })

    it('does not check a uid the indexer lacks', async () => {
      const result = await run(claim(propertyRow(version, { time: 130, values: ['Unknown'] })))
      expect(item(result, 'values', 'title')).toMatchObject({ status: 'not_checked' })
    })

    it('lists attested fields the receipt does not name as omitted', async () => {
      const result = await run(receipt({ storage: [], related: [] }))
      expect(result.values.items?.filter((i) => i.status === 'omitted').map((i) => i.key).sort()).toEqual(['cos', 'html'])
      expect(result.values.status).toBe('passed')
    })

    it('checks the content behind a named field that has no storage entry', async () => {
      const subject = receipt({ properties: [{ key: 'html', easName: 'html', uid: body.id }], storage: [] })
      expect(item(await run(subject), 'storage', 'html')).toMatchObject({ status: 'passed' })
      const down = await run(subject, { gatewaysDown: true })
      expect(down.storage.status).toBe('not_checked')
    })
  })

  describe('the Version claim', () => {
    it('fails values for a Version superseded before asOf', async () => {
      const later = versionRow(seed, { time: 500 })
      const result = await run(receipt(), { rows: [...ROWS, later] })
      expect(item(result, 'values', 'versionUid')).toMatchObject({ status: 'failed' })
      expect(result.currency.status).toBe('failed')
    })

    it('fails values for a Version made after asOf', async () => {
      const result = await run(receipt({ asOf: 105, properties: [], storage: [], related: [] }))
      expect(result.values.status).toBe('failed')
    })
  })

  describe('storage claims', () => {
    const entry = (changes: Partial<typeof storage>) => receipt({ storage: [{ ...storage, ...changes }] })
    const elsewhere = storageSeed(dataItem(utf8('<p>Other</p>')).txId, { bump: 1 })

    it.each([
      ['a hash that is not the stored body', { sha256: '0'.repeat(64) }],
      ['a transaction id the attestation does not hold', { txId: 'A'.repeat(43) }],
      ['a storage seed the Version does not name', { storageSeedUid: elsewhere.seed.id, uid: elsewhere.property.id }],
      ['a uid that is not the transaction id attestation', { uid: title.id }],
      ['a key the storage seed is not held under', { key: 'cover' }],
    ])('fails storage for %s', async (_, changes) => {
      const result = await run(entry(changes), { rows: [...ROWS, ...elsewhere.rows] })
      expect(result.storage.status).toBe('failed')
    })

    it('fails storage for an id superseded before asOf, and outdated for one superseded after', async () => {
      const newer = propertyRow(html.version, {
        definition: 'string storage_transaction_id',
        values: [elsewhere.property.id.slice(2, 45)],
        time: 500,
      })
      const rows = [...ROWS, newer]
      expect((await run(receipt(), { rows })).storage.status).toBe('failed')
      const early = await run(receipt({ asOf: 400 }), { rows })
      expect(statuses(early)).toEqual({ ...PASSED, currency: 'failed' })
    })

    it('does not check a legacy id that cannot be recovered', async () => {
      const legacy = storageSeed(`0x${'0'.repeat(62)}20`, { bump: 1 }, 'bytes32 storage_transaction_id')
      const pointer = propertyRow(version, { definition: 'bytes32 html', values: [legacy.seed.id], time: 130 })
      const subject = receipt({ storage: [{ ...storage, storageSeedUid: legacy.seed.id, uid: legacy.property.id }] })
      const result = await run(subject, { rows: [...ROWS, pointer, ...legacy.rows] })
      expect(item(result, 'storage', 'html')).toMatchObject({
        status: 'not_checked',
        detail: 'no recoverable transaction id',
      })
    })

    it('does not check when the gateways are down', async () => {
      const result = await run(receipt(), { gatewaysDown: true })
      expect(result.storage.status).toBe('not_checked')
    })

    it('fails attestations for a storage seed from another attester', async () => {
      const foreign = storageSeed(post.txId, { attester: OTHER })
      const pointer = propertyRow(version, { definition: 'bytes32 html', values: [foreign.seed.id], time: 130 })
      const subject = receipt({ storage: [{ ...storage, storageSeedUid: foreign.seed.id, uid: foreign.property.id }] })
      const result = await run(subject, { rows: [...ROWS, pointer, ...foreign.rows] })
      expect(result.attestations.status).toBe('failed')
      expect(result.storage.status).toBe('failed')
    })
  })

  describe('a failed request', () => {
    const unknown = propertyRow(version, { time: 130, values: ['Unknown'] })

    it('leaves only the property claim it was for unchecked', async () => {
      const subject = receipt({
        properties: [
          { key: 'title', easName: 'title', uid: unknown.id },
          { key: 'cos', easName: 'co_author_identity_ids', uid: authors.id },
        ],
      })
      const result = await run(subject, { easDown: (uids) => uids.includes(unknown.id) })
      expect(item(result, 'values', 'title')).toMatchObject({ status: 'not_checked' })
      expect(item(result, 'values', 'cos')).toMatchObject({ status: 'passed' })
      expect(result.storage.status).toBe('passed')
    })

    it('leaves only the storage claim it was for unchecked', async () => {
      const result = await run(receipt(), { easDown: (uids) => uids.includes(html.seed.id) })
      expect(result.values.status).toBe('passed')
      expect(item(result, 'storage', 'html')).toMatchObject({ status: 'not_checked' })
      expect(result.attestations.status).toBe('passed')
    })
  })

  describe('a seed that is itself Html', () => {
    const own = (key: string) =>
      receipt({
        seedUid: html.seed.id,
        versionUid: html.version.id,
        properties: [],
        storage: [{ ...storage, key, storageSeedUid: html.seed.id }],
        related: [],
      })
    const caption = propertyRow(html.version, { definition: 'string caption', values: ['A caption'], time: 120 })

    it('passes its own content', async () => {
      const result = await run(own('html'), { rows: [...ROWS, caption] })
      expect(statuses(result)).toEqual(PASSED)
    })

    it('fails values for a key another field holds', async () => {
      const result = await run(own('caption'), { rows: [...ROWS, caption] })
      expect(item(result, 'values', 'caption')).toMatchObject({ status: 'failed' })
      expect(result.values.status).toBe('failed')
    })
  })

  it('reports encrypted content behind a field with no storage entry', async () => {
    const envelope = dataItem(utf8('seed-private/v1\n…'), {
      tags: [{ name: 'Seed-Encryption', value: 'seed-private/v1' }],
    })
    const secret = storageSeed(envelope.txId)
    const link = propertyRow(version, { definition: 'bytes32 html', values: [secret.seed.id], time: 120 })
    const subject = receipt({
      properties: [{ key: 'html', easName: 'html', uid: link.id }],
      storage: [],
      related: [],
    })
    const result = await run(subject, { rows: [seed, version, link, ...secret.rows], items: [envelope] })
    expect(result.storage.status).toBe('passed')
    expect(seedVerificationState(result).reasons).toContain('encrypted content')
  })

  describe('related claims', () => {
    const avatarBody = utf8('<p>avatar</p>')
    const avatarItem = dataItem(avatarBody)
    const avatar = storageSeed(avatarItem.txId, { bump: 2 })
    const pointer = propertyRow(author.version, { definition: 'bytes32 avatar', values: [avatar.seed.id], time: 120 })
    const withAvatar = { rows: [...ROWS, pointer, ...avatar.rows], items: [post, avatarItem] }

    it('checks the stored content of a related seed', async () => {
      const result = await run(receipt(), withAvatar)
      const related = result.related['co_authors[0]']!
      expect(statuses(related)).toEqual(PASSED)
      expect(item(related, 'storage', 'avatar')).toMatchObject({ status: 'passed', uid: avatar.property.id })
      expect(related.values.detail).toBe('the Version was checked')
    })

    it("does not pass a related seed's content no gateway serves", async () => {
      const result = await run(receipt({ storage: [] , properties: [] }), { ...withAvatar, gatewaysDown: true })
      expect(result.related['co_authors[0]']!.storage.status).toBe('not_checked')
    })

    it('checks the content of a related seed that is itself Html', async () => {
      const subject = receipt({
        properties: [{ key: 'html', easName: 'html', uid: body.id }],
        storage: [],
        related: [{ key: 'html', seedUid: html.seed.id, versionUid: html.version.id, asOf: 1000 }],
      })
      const result = await run(subject, { gatewaysDown: true })
      expect(result.related['html']!.storage.status).toBe('not_checked')
    })

    it('fails values for a related seed the Version does not name', async () => {
      const subject = receipt({
        related: [{ ...related, seedUid: stranger.seed.id, versionUid: stranger.version.id }],
      })
      const result = await run(subject)
      expect(item(result, 'values', 'co_authors')).toMatchObject({ status: 'failed' })
      expect(result.values.status).toBe('failed')
    })

    it('fails the related seed for a Version superseded before its asOf', async () => {
      const later = versionRow(author.seed, { time: 500 })
      const result = await run(receipt(), { rows: [...ROWS, later] })
      expect(result.related['co_authors[0]']!.values.status).toBe('failed')
      expect(result.currency.status).toBe('failed')
    })

    it('marks the whole result outdated when a related seed has a newer Version', async () => {
      const later = versionRow(author.seed, { time: 2000 })
      const result = await run(receipt(), { rows: [...ROWS, later] })
      expect(result.related['co_authors[0]']!.currency.status).toBe('failed')
      expect(result.currency.status).toBe('failed')
      expect(result.values.status).toBe('passed')
    })
  })
})
