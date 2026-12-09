import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { setConfigRef } from '../config'
import { getPublishPublicClient, resetPublishPublicClient } from './chainClient'

/** A JSON-RPC node on this machine that answers eth_blockNumber after DELAY_MS. */
const DELAY_MS = 400
let server: ReturnType<typeof Bun.serve>

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const body = (await req.json()) as { id: number }
      await Bun.sleep(DELAY_MS)
      return Response.json({ jsonrpc: '2.0', id: body.id, result: '0x2a' })
    },
  })
})

afterAll(() => {
  server.stop(true)
})

afterEach(() => {
  setConfigRef(null)
  resetPublishPublicClient()
})

const configWith = (rpcTimeoutMs?: number) =>
  setConfigRef({
    uploadApiBaseUrl: 'http://127.0.0.1:9',
    rpcUrl: `http://127.0.0.1:${server.port}`,
    ...(rpcTimeoutMs !== undefined && { rpcTimeoutMs }),
  })

describe('getPublishPublicClient rpcTimeoutMs', () => {
  test('a node slower than rpcTimeoutMs times out', async () => {
    configWith(100)
    await expect(getPublishPublicClient().getBlockNumber({ cacheTime: 0 })).rejects.toMatchObject({
      name: 'TimeoutError',
    })
  }, 10_000)

  test('a longer rpcTimeoutMs waits for a slow node', async () => {
    configWith(5_000)
    expect(await getPublishPublicClient().getBlockNumber({ cacheTime: 0 })).toBe(42n)
  }, 10_000)

  test('changing rpcTimeoutMs builds a new client', () => {
    configWith(100)
    const short = getPublishPublicClient()
    configWith(5_000)
    expect(getPublishPublicClient()).not.toBe(short)
  })
})
