import Arweave from 'arweave'
import type { JWKInterface } from 'arweave/node/lib/wallet'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  BaseArweaveClient,
  DEFAULT_ARWEAVE_HOST,
  invalidateReadGatewayCache,
  setPreferredArweaveReadBaseUrls,
} from '@seedprotocol/arweave'

/**
 * An in-process Arweave gateway for tests, so tests of the Arweave client make real HTTP requests
 * without depending on a public gateway's uptime.
 *
 * It serves the routes the Node client and `downloadFiles` use, with gateway semantics:
 *
 * - `POST /tx` takes a signed transaction with its data in the body, and answers 400 when the
 *   signature doesn't verify or `data_size` doesn't match the data.
 * - `GET /tx_anchor`, `GET /price/<bytes>[/<target>]` for `createTransaction`.
 * - `GET /<id>` and `GET /raw/<id>` serve the data with the `Content-Type` tag as content type;
 *   404 for an unknown id. A posted transaction is served before it is mined, as arlocal did.
 * - `GET /tx/<id>/offset` and `GET /chunk/<offset>`, which `transactions.getData` reads first.
 *   Each transaction gets its own range of a weave offset; a chunk answers from its offset to the
 *   end of that transaction's data.
 * - `POST /graphql`: `transaction(id)` and `transactions(ids, owners, first, after)` with id,
 *   anchor, signature, recipient, owner, data, tags and block. A transaction has a block once mined.
 *
 * Anything else answers 404. Balances aren't tracked, so any wallet can post.
 */
export type LocalArweave = {
  /** `http://127.0.0.1:<port>` */
  baseUrl: string
  host: string
  arweave: Arweave
  /** Signs and posts a transaction, and mines it unless `mine` is false. */
  postTransaction: (
    data: string | Uint8Array,
    tags?: { name: string; value: string }[],
    options?: { mine?: boolean },
  ) => Promise<string>
  /** `/raw/<id>` answers `status` from now on. */
  failRawRead: (transactionId: string, status: number) => void
  stop: () => Promise<void>
}

type StoredTransaction = {
  id: string
  anchor: string
  signature: string
  recipient: string
  owner: { address: string; key: string }
  tags: { name: string; value: string }[]
  data: Uint8Array
  /** Inclusive weave offset of the last byte. */
  endOffset: number
  block: { id: string; height: number; timestamp: number; previous: string } | null
}

const SCHEMA = /* GraphQL */ `
  type Tag { name: String!, value: String! }
  type Owner { address: String!, key: String! }
  type MetaData { size: String!, type: String }
  type Block { id: ID!, height: Int!, timestamp: Int!, previous: ID! }
  type Transaction {
    id: ID!
    anchor: String!
    signature: String!
    recipient: String!
    owner: Owner!
    data: MetaData!
    tags: [Tag!]!
    block: Block
  }
  type TransactionEdge { cursor: String!, node: Transaction! }
  type PageInfo { hasNextPage: Boolean! }
  type TransactionConnection { pageInfo: PageInfo!, edges: [TransactionEdge!]! }
  type Query {
    transaction(id: ID!): Transaction
    transactions(ids: [ID!], owners: [String!], first: Int = 10, after: String): TransactionConnection!
  }
`

const b64urlToText = (value: string) => Buffer.from(value, 'base64url').toString('utf8')

const readBody = async (req: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

const send = (res: ServerResponse, status: number, body: string | Uint8Array = '', contentType = 'text/plain') => {
  res.writeHead(status, { 'content-type': contentType })
  res.end(body)
}

export async function startLocalArweave(): Promise<LocalArweave> {
  const { createServer } = await import('node:http')
  const { randomBytes } = await import('node:crypto')
  const { buildSchema, graphql } = await import('graphql')

  const verifier = Arweave.init({})
  const transactions = new Map<string, StoredTransaction>()
  const failedReads = new Map<string, number>()
  let weaveSize = 0
  let height = 0
  let lastBlockId = randomBytes(48).toString('base64url')

  const contentType = (tx: StoredTransaction) =>
    tx.tags.find((t) => t.name.toLowerCase() === 'content-type')?.value ?? 'application/octet-stream'

  const toGraphQL = (tx: StoredTransaction) => ({
    ...tx,
    data: { size: String(tx.data.byteLength), type: tx.tags.find((t) => t.name === 'Content-Type')?.value ?? null },
  })

  const schema = buildSchema(SCHEMA)
  const rootValue = {
    transaction: ({ id }: { id: string }) => {
      const tx = transactions.get(id)
      return tx ? toGraphQL(tx) : null
    },
    transactions: ({ ids, owners, first, after }: { ids?: string[]; owners?: string[]; first: number; after?: string }) => {
      const all = [...transactions.values()]
        .filter((tx) => !ids || ids.includes(tx.id))
        .filter((tx) => !owners || owners.includes(tx.owner.address))
      const start = after ? all.findIndex((tx) => tx.id === after) + 1 : 0
      const page = all.slice(start, start + first)
      return {
        pageInfo: { hasNextPage: start + first < all.length },
        edges: page.map((tx) => ({ cursor: tx.id, node: toGraphQL(tx) })),
      }
    },
  }

  const postTx = async (req: IncomingMessage, res: ServerResponse) => {
    const raw = JSON.parse((await readBody(req)).toString('utf8'))
    const tx = verifier.transactions.fromRaw(raw)
    const data = Buffer.from(raw.data ?? '', 'base64url')
    if (data.byteLength !== Number(tx.data_size)) return send(res, 400, 'data_size does not match the data')
    if (!(await verifier.transactions.verify(tx))) return send(res, 400, 'Transaction verification failed.')
    if (transactions.has(tx.id)) return send(res, 208, 'Transaction already processed.')
    weaveSize += data.byteLength
    transactions.set(tx.id, {
      id: tx.id,
      anchor: tx.last_tx,
      signature: tx.signature,
      recipient: tx.target,
      owner: { address: await verifier.wallets.ownerToAddress(tx.owner), key: tx.owner },
      tags: tx.tags.map((t) => ({ name: b64urlToText(t.name), value: b64urlToText(t.value) })),
      data: new Uint8Array(data),
      endOffset: weaveSize - 1,
      block: null,
    })
    send(res, 200, 'OK')
  }

  const mine = () => {
    const pending = [...transactions.values()].filter((tx) => !tx.block)
    if (pending.length === 0) return
    const block = {
      id: randomBytes(48).toString('base64url'),
      height: ++height,
      timestamp: Math.floor(Date.now() / 1000),
      previous: lastBlockId,
    }
    lastBlockId = block.id
    for (const tx of pending) tx.block = block
  }

  const route = async (req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname
    const parts = path.split('/').filter(Boolean)

    if (req.method === 'POST' && path === '/tx') return postTx(req, res)
    if (req.method === 'POST' && path === '/graphql') {
      const { query, variables } = JSON.parse((await readBody(req)).toString('utf8'))
      const result = await graphql({ schema, source: query, rootValue, variableValues: variables })
      return send(res, 200, JSON.stringify(result), 'application/json')
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 404, 'Not Found')

    if (path === '/tx_anchor') return send(res, 200, lastBlockId)
    if (parts[0] === 'price' && parts[1]) return send(res, 200, String(1_000_000 + Number(parts[1]) * 1_000))
    if (parts[0] === 'tx' && parts[2] === 'offset') {
      const tx = transactions.get(parts[1]!)
      if (!tx) return send(res, 404, 'Not Found')
      return send(res, 200, JSON.stringify({ size: String(tx.data.byteLength), offset: String(tx.endOffset) }), 'application/json')
    }
    if (parts[0] === 'chunk' && parts[1]) {
      const offset = Number(parts[1])
      const tx = [...transactions.values()].find(
        (t) => offset > t.endOffset - t.data.byteLength && offset <= t.endOffset,
      )
      if (!tx) return send(res, 404, 'Not Found')
      const chunk = tx.data.subarray(offset - (tx.endOffset - tx.data.byteLength + 1))
      return send(res, 200, JSON.stringify({ chunk: Buffer.from(chunk).toString('base64url'), data_path: '', tx_path: '' }), 'application/json')
    }

    const isRaw = parts[0] === 'raw'
    const id = isRaw ? parts[1] : parts[0]
    if (id && parts.length === (isRaw ? 2 : 1)) {
      const failure = isRaw ? failedReads.get(id) : undefined
      if (failure !== undefined) return send(res, failure)
      const tx = transactions.get(id)
      if (!tx) return send(res, 404, 'Not Found')
      return send(res, 200, tx.data, contentType(tx))
    }
    send(res, 404, 'Not Found')
  }

  const server = createServer((req, res) => {
    route(req, res).catch((error) => send(res, 500, String(error)))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (typeof address !== 'object' || !address) throw new Error('local Arweave gateway has no port')

  const port = address.port
  const host = `127.0.0.1:${port}`
  const baseUrl = `http://${host}`
  const arweave = Arweave.init({ host: '127.0.0.1', port, protocol: 'http' })
  const wallet: JWKInterface = await arweave.wallets.generate()

  return {
    baseUrl,
    host,
    arweave,
    async postTransaction(data, tags = [], { mine: shouldMine = true } = {}) {
      const tx = await arweave.createTransaction({ data }, wallet)
      for (const tag of tags) tx.addTag(tag.name, tag.value)
      await arweave.transactions.sign(tx, wallet)
      const posted = await arweave.transactions.post(tx)
      if (posted.status !== 200) throw new Error(`local Arweave post failed: ${posted.status}`)
      if (shouldMine) mine()
      return tx.id
    },
    failRawRead(transactionId, status) {
      failedReads.set(transactionId, status)
    },
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  }
}

/**
 * Points the Arweave client at `node` alone: reads are pinned with `ARWEAVE_READ_GATEWAYS`, so the
 * public fallbacks are never asked. Returns a function that restores the default host.
 */
export function pinArweaveClientTo(node: LocalArweave): () => void {
  const previousReadGateways = process.env.ARWEAVE_READ_GATEWAYS
  process.env.ARWEAVE_READ_GATEWAYS = node.host
  BaseArweaveClient.setHost(node.baseUrl)
  setPreferredArweaveReadBaseUrls([])
  BaseArweaveClient.resetReadGatewaySelectionStateForTests()
  invalidateReadGatewayCache()
  return () => {
    if (previousReadGateways === undefined) delete process.env.ARWEAVE_READ_GATEWAYS
    else process.env.ARWEAVE_READ_GATEWAYS = previousReadGateways
    BaseArweaveClient.setPreferredReadGateway(DEFAULT_ARWEAVE_HOST)
    invalidateReadGatewayCache()
  }
}
