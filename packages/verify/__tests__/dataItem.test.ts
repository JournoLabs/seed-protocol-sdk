import { secp256k1 } from '@noble/curves/secp256k1.js'
import { describe, expect, it } from 'vitest'
import { checkDataItem, type DataItemHeader } from '../src/arweave/dataItem'
import { readBody, readDataItemHeader } from '../src/arweave/gateway'
import { ServiceError } from '../src/eas/indexer'
import { b64, dataItem, join, OTHER_KEY, sha, utf8 } from './fixtures/dataItem'
import vectors from './fixtures/dataItemVectors.json'

const body = utf8('<p>A post body</p>')
const flipped = () => {
  const changed = body.slice()
  changed[3]! ^= 1
  return changed
}
const failed = { ok: false, reason: expect.any(String) }

describe('checkDataItem', () => {
  it('passes the signed body', async () => {
    const { txId, header } = dataItem(body)
    expect(await checkDataItem(txId, header, body)).toEqual({ ok: true })
  })

  it('passes with a target and with neither tags nor anchor', async () => {
    const targeted = dataItem(body, { target: new Uint8Array(32).fill(5) })
    expect(await checkDataItem(targeted.txId, targeted.header, body)).toEqual({ ok: true })
    const bare = dataItem(body, { tags: [], anchor: new Uint8Array(0) })
    expect(await checkDataItem(bare.txId, bare.header, body)).toEqual({ ok: true })
  })

  it('passes a signature whose v is 0 or 1', async () => {
    const { header } = dataItem(body)
    const signature = header.signature.slice()
    signature[64]! -= 27
    expect(await checkDataItem(b64(sha('sha256', signature)), { ...header, signature }, body)).toEqual({ ok: true })
  })

  it('fails a body with one byte changed', async () => {
    const { txId, header } = dataItem(body)
    expect(await checkDataItem(txId, header, flipped())).toEqual(failed)
  })

  it("fails another item's signature, under either item's id", async () => {
    const item = dataItem(body)
    const other = dataItem(utf8('another body'))
    const header = { ...item.header, signature: other.header.signature }
    expect(await checkDataItem(item.txId, header, body)).toEqual(failed)
    expect(await checkDataItem(other.txId, header, body)).toEqual(failed)
  })

  it('fails an id that is not the hash of the signature', async () => {
    const { header } = dataItem(body)
    expect(await checkDataItem(dataItem(flipped()).txId, header, body)).toEqual(failed)
  })

  it.each<[string, (header: DataItemHeader) => Partial<DataItemHeader>]>([
    ['a tag value', (h) => ({ tags: h.tags.map((t, i) => (i === 1 ? { ...t, value: 'text/plain' } : t)) })],
    ['the tag order', (h) => ({ tags: [...h.tags].reverse() })],
    ['the owner', () => ({ owner: secp256k1.getPublicKey(OTHER_KEY, false) })],
    ['the anchor', () => ({ anchor: new Uint8Array(32).fill(2) })],
    ['the target', () => ({ target: new Uint8Array(32).fill(2) })],
  ])('fails when %s is changed', async (_what, change) => {
    const { txId, header } = dataItem(body)
    expect(await checkDataItem(txId, { ...header, ...change(header) }, body)).toEqual(failed)
  })

  it('fails a signature that no key can be recovered from', async () => {
    const { header } = dataItem(body)
    for (const signature of [new Uint8Array(65), join(header.signature.slice(0, 64), new Uint8Array([5]))]) {
      expect(await checkDataItem(b64(sha('sha256', signature)), { ...header, signature }, body)).toEqual(failed)
    }
  })

  it.each(vectors)('passes the known answer $source, and fails it with a byte changed', async (vector) => {
    const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'base64url'))
    const header: DataItemHeader = {
      signatureType: 3,
      signature: bytes(vector.signature),
      owner: bytes(vector.owner),
      target: bytes(vector.target),
      anchor: bytes(vector.anchor),
      tags: vector.tags,
    }
    const signed = bytes(vector.body)
    expect(await checkDataItem(vector.id, header, signed)).toEqual({ ok: true })
    signed[3]! ^= 1
    expect(await checkDataItem(vector.id, header, signed)).toEqual(failed)
  })

  it('names the lengths of a signature type it does not know', async () => {
    const { txId, header } = dataItem(body)
    expect(await checkDataItem(txId, { ...header, signatureType: 0, owner: new Uint8Array(42) }, body)).toEqual({
      ok: 'unsupported',
      reason: 'unknown signature type (signature 65 bytes, owner 42 bytes)',
    })
  })

  it('does not support other signature types', async () => {
    const { txId, header } = dataItem(body)
    expect(await checkDataItem(txId, { ...header, signatureType: 1 }, body)).toEqual({
      ok: 'unsupported',
      reason: 'signature type 1 not supported',
    })
  })
})

const A = 'https://a.example.com'
const B = 'https://b.example.com'

/** A fetch that answers by gateway origin, recording the requests. */
function gateways(answers: Record<string, () => Response>) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    const answer = answers[new URL(url).origin]
    if (!answer) throw new TypeError('fetch failed')
    return answer()
  }) as typeof globalThis.fetch
  return { fetch, calls }
}

const item = dataItem(body)
const node = (overrides: Record<string, unknown> = {}) => ({
  id: item.txId,
  signature: b64(item.header.signature),
  owner: { key: b64(item.header.owner) },
  recipient: '',
  anchor: b64(item.header.anchor),
  tags: item.header.tags,
  ...overrides,
})
const found = (overrides?: Record<string, unknown>) => () => Response.json({ data: { transaction: node(overrides) } })
const absent = () => Response.json({ data: { transaction: null } })

describe('readDataItemHeader', () => {
  it('reads a header that checks against the body', async () => {
    const { fetch, calls } = gateways({ [A]: found() })
    const header = await readDataItemHeader([`${A}/`], item.txId, { fetch })
    expect(header).toEqual(item.header)
    expect(await checkDataItem(item.txId, header!, body)).toEqual({ ok: true })
    expect(calls[0]!.url).toBe(`${A}/graphql`)
    expect(JSON.parse(calls[0]!.init!.body as string)).toMatchObject({
      operationName: 'VerifyDataItem',
      variables: { id: item.txId },
    })
  })

  it('reads a null anchor and recipient as empty', async () => {
    const { fetch } = gateways({ [A]: found({ anchor: null, recipient: null }) })
    const header = await readDataItemHeader([A], item.txId, { fetch })
    expect([header!.anchor.length, header!.target.length]).toEqual([0, 0])
  })

  it.each([
    [64, 32, 2],
    [512, 512, 1],
    [65, 42, 0],
  ])('reads a %i-byte signature with a %i-byte owner as type %i', async (signature, owner, type) => {
    const { fetch } = gateways({
      [A]: found({ signature: b64(new Uint8Array(signature).fill(1)), owner: { key: b64(new Uint8Array(owner).fill(1)) } }),
    })
    expect((await readDataItemHeader([A], item.txId, { fetch }))!.signatureType).toBe(type)
  })

  // The gateway serves the body but hasn't indexed the item yet.
  it('returns null when a gateway has the body but no GraphQL item', async () => {
    const { fetch } = gateways({ [A]: absent })
    expect(await readDataItemHeader([A], item.txId, { fetch })).toBeNull()
  })

  it('returns null when one gateway lacks the item and the other does not answer', async () => {
    for (const list of [[A, B], [B, A]]) {
      const { fetch } = gateways({ [A]: absent })
      expect(await readDataItemHeader(list, item.txId, { fetch })).toBeNull()
    }
  })

  it('asks the next gateway when one lacks the item', async () => {
    const { fetch } = gateways({ [A]: absent, [B]: found() })
    expect(await readDataItemHeader([A, B], item.txId, { fetch })).toEqual(item.header)
  })

  it.each<[string, () => Response]>([
    ['a 500', () => new Response('no', { status: 500 })],
    ['not JSON', () => new Response('<html>')],
    ['a GraphQL error', () => Response.json({ errors: [{ message: 'no' }], data: { transaction: null } })],
    ['no transaction field', () => Response.json({ data: {} })],
    ['another item', found({ id: 'other' })],
    ['padded base64', found({ signature: `${b64(item.header.signature)}=` })],
    ['base64 rather than base64url', found({ anchor: '+/'.repeat(21) + 'A' })],
    ['no signature', found({ signature: '' })],
    ['no owner key', found({ owner: { key: '' } })],
    ['a short anchor', found({ anchor: b64(new Uint8Array(31)) })],
    ['a tag without a value', found({ tags: [{ name: 'a' }] })],
    ['129 tags', found({ tags: Array.from({ length: 129 }, () => ({ name: 'a', value: 'b' })) })],
    ['a 202', () => new Response(JSON.stringify({ data: { transaction: null } }), { status: 202 })],
  ])('passes over a gateway that answers %s', async (_what, answer) => {
    const { fetch } = gateways({ [A]: answer, [B]: found() })
    expect(await readDataItemHeader([A, B], item.txId, { fetch })).toEqual(item.header)
    await expect(readDataItemHeader([A], item.txId, { fetch })).rejects.toMatchObject({ service: 'gateway' })
  })

  it('throws when no gateway answers, the signal is aborted or none is given', async () => {
    const { fetch } = gateways({ [A]: found() })
    await expect(readDataItemHeader([B], item.txId, { fetch })).rejects.toThrow(ServiceError)
    await expect(readDataItemHeader([A], item.txId, { fetch, signal: AbortSignal.abort() })).rejects.toThrow(
      ServiceError,
    )
    await expect(readDataItemHeader([], item.txId, { fetch })).rejects.toThrow(ServiceError)
  })
})

describe('readBody', () => {
  it('reads /raw from the first gateway that serves it', async () => {
    const { fetch, calls } = gateways({
      [A]: () => new Response('not found', { status: 404 }),
      [B]: () => new Response(body),
    })
    expect(await readBody([A, `${B}/`], item.txId, { fetch })).toEqual(body)
    expect(calls.map((call) => call.url)).toEqual([`${A}/raw/${item.txId}`, `${B}/raw/${item.txId}`])
  })

  it.each([202, 203, 204, 206])('passes over a gateway that answers %i', async (status) => {
    const { fetch } = gateways({
      [A]: () => new Response(status === 204 ? null : 'Pending', { status }),
      [B]: () => new Response(body),
    })
    expect(await readBody([A, B], item.txId, { fetch })).toEqual(body)
    await expect(readBody([A], item.txId, { fetch })).rejects.toMatchObject({ service: 'gateway' })
  })

  it('reads 128 tags from a header', async () => {
    const tags = Array.from({ length: 128 }, () => ({ name: 'a', value: 'b' }))
    const { fetch } = gateways({ [A]: found({ tags }) })
    expect((await readDataItemHeader([A], item.txId, { fetch }))!.tags).toHaveLength(128)
  })

  it('throws when no gateway serves it', async () => {
    const { fetch } = gateways({ [A]: () => new Response('not found', { status: 404 }) })
    await expect(readBody([A, B], item.txId, { fetch })).rejects.toMatchObject({ service: 'gateway' })
  })
})
