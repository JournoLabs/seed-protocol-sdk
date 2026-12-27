// The EAS indexer and Arweave gateways as one `fetch`, served from rows and data items.
import type { IndexerRow } from '../../src/eas/indexer.js'
import type { dataItem } from './dataItem.js'
import { fakeEas } from './eas.js'

export type Item = ReturnType<typeof dataItem>

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')

export type Outages = {
  gatewaysDown?: boolean
  /** Whether the indexer answers 503 to the request for these uids (by `id` or `refUID`). */
  easDown?: (uids: string[]) => boolean
}

/** A gateway's GraphQL query for many transactions' tags (`transactions(ids: …)`). */
const TAGS_QUERY = /\btransactions\s*\(/

/**
 * Every gateway in `gateways` (any origin when it is left out) holds `items`; other URLs are the
 * EAS indexer. `tagRequests` holds the ids of each `transactions(ids: …)` tags query, in order.
 */
export function fakeNetwork(rows: IndexerRow[], items: Item[], { gatewaysDown = false, easDown }: Outages = {}) {
  const eas = fakeEas(rows)
  const urls: string[] = []
  const tagRequests: string[][] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    urls.push(url.href)
    const id = /^\/raw\/(.+)$/.exec(url.pathname)?.[1]
    const request = init?.body ? JSON.parse(String(init.body)) : undefined
    const isTags = !id && TAGS_QUERY.test(String(request.query))
    if (!id && !isTags && request.operationName !== 'VerifyDataItem') {
      const { where } = request.variables
      if (easDown?.((where.id ?? where.refUID).in)) return new Response('no', { status: 503 })
      return eas.fetch(input, init)
    }
    if (isTags) tagRequests.push([...request.variables.ids])
    if (gatewaysDown) throw new TypeError('fetch failed')
    if (isTags) {
      const ids: string[] = request.variables.ids
      const edges = items
        .filter((item) => ids.includes(item.txId))
        .map((item) => ({ node: { id: item.txId, tags: item.header.tags } }))
      return Response.json({ data: { transactions: { edges } } })
    }
    if (id) {
      const found = items.find((item) => item.txId === id)
      return found ? new Response(found.body as BodyInit) : new Response('no', { status: 404 })
    }
    const found = items.find((item) => item.txId === request.variables.id)
    const transaction = found && {
      id: found.txId,
      signature: b64(found.header.signature),
      owner: { key: b64(found.header.owner) },
      recipient: '',
      anchor: b64(found.header.anchor),
      tags: found.header.tags,
    }
    return Response.json({ data: { transaction: transaction ?? null } })
  }) as typeof globalThis.fetch
  return { fetch, urls, tagRequests }
}
