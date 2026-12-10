import { afterEach, describe, expect, mock, test } from 'bun:test'
import { setConfigRef } from '../config'
import { PublishServiceUnreachableError, PublishTransactionRevertedError } from '../errors'
import { getPublishPublicClient, readUntil, resetPublishPublicClient, waitForPublishReceipt } from './chainClient'

const HASH = `0x${'12'.repeat(32)}` as const

function stubReceipt(status: 'success' | 'reverted') {
  setConfigRef({ uploadApiBaseUrl: 'http://127.0.0.1:9', rpcUrl: 'https://example.invalid/rpc' })
  const client = getPublishPublicClient() as unknown as { waitForTransactionReceipt: unknown }
  client.waitForTransactionReceipt = async () => ({ status, transactionHash: HASH, logs: [] })
}

afterEach(() => {
  setConfigRef(null)
  resetPublishPublicClient()
})

describe('waitForPublishReceipt', () => {
  test('returns a successful receipt', async () => {
    stubReceipt('success')
    await expect(waitForPublishReceipt(HASH)).resolves.toMatchObject({ status: 'success' })
  })

  test('throws PublishTransactionRevertedError for a reverted receipt', async () => {
    stubReceipt('reverted')
    const err = await waitForPublishReceipt(HASH).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(PublishTransactionRevertedError)
    expect(err).toMatchObject({ transactionHash: HASH, receipt: { status: 'reverted' } })
  })
})

/** A JSON-RPC node that mines an empty block per `eth_blockNumber`, with `PENDING` in its mempool and `receipt()` as its receipt. */
function rpcServer(receipt: () => unknown) {
  let block = 1
  const results: Record<string, () => unknown> = {
    eth_getTransactionReceipt: receipt,
    eth_getTransactionByHash: () => PENDING,
    eth_getBlockByNumber: () => BLOCK,
    eth_blockNumber: () => `0x${(block++).toString(16)}`,
  }
  return Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const { id, method } = (await req.json()) as { id: number; method: string }
      return Response.json({ jsonrpc: '2.0', id, result: results[method]?.() ?? null })
    },
  })
}

const BLOCK = {
  number: '0x1',
  hash: `0x${'34'.repeat(32)}`,
  parentHash: `0x${'00'.repeat(32)}`,
  timestamp: '0x1',
  gasLimit: '0x1c9c380',
  gasUsed: '0x0',
  baseFeePerGas: '0x1',
  transactions: [],
}

const PENDING = {
  hash: HASH,
  blockHash: null,
  blockNumber: null,
  transactionIndex: null,
  from: `0x${'56'.repeat(20)}`,
  to: `0x${'78'.repeat(20)}`,
  nonce: '0x0',
  value: '0x0',
  input: '0x',
  gas: '0x5208',
  maxFeePerGas: '0x1',
  maxPriorityFeePerGas: '0x1',
  type: '0x2',
  chainId: '0x14a34',
  v: '0x0',
  r: `0x${'01'.repeat(32)}`,
  s: `0x${'01'.repeat(32)}`,
}

const MINED = {
  transactionHash: HASH,
  blockHash: `0x${'34'.repeat(32)}`,
  blockNumber: '0x1',
  transactionIndex: '0x0',
  from: `0x${'56'.repeat(20)}`,
  to: `0x${'78'.repeat(20)}`,
  cumulativeGasUsed: '0x5208',
  gasUsed: '0x5208',
  effectiveGasPrice: '0x1',
  contractAddress: null,
  logs: [],
  logsBloom: `0x${'00'.repeat(256)}`,
  status: '0x1',
  type: '0x2',
}

describe('waitForPublishReceipt: an RPC with no response', () => {
  test('fails with RPC_UNREACHABLE once the RPC has not answered for three request timeouts', async () => {
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') })
    const port = server.port
    const rpcUrl = `http://127.0.0.1:${port}/rpc/${'k'.repeat(24)}`
    server.stop(true)
    setConfigRef({ uploadApiBaseUrl: 'http://127.0.0.1:9', rpcUrl, rpcTimeoutMs: 200 })
    const started = performance.now()
    const err = await waitForPublishReceipt(HASH).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(PublishServiceUnreachableError)
    expect(err).toMatchObject({ code: 'RPC_UNREACHABLE', url: `http://127.0.0.1:${port}/rpc/REDACTED`, userOpSent: undefined })
    expect(performance.now() - started).toBeLessThan(5_000)
  })

  test('a receipt that is not found yet keeps waiting past that deadline', async () => {
    const minedAt = performance.now() + 1_500
    const server = rpcServer(() => (performance.now() >= minedAt ? MINED : null))
    try {
      setConfigRef({ uploadApiBaseUrl: 'http://127.0.0.1:9', rpcUrl: `http://127.0.0.1:${server.port}`, rpcTimeoutMs: 200 })
      await expect(waitForPublishReceipt(HASH)).resolves.toMatchObject({ status: 'success', transactionHash: HASH })
    } finally {
      server.stop(true)
    }
  })
})

describe('readUntil', () => {
  test('stops reading once a result is accepted', async () => {
    const read = mock(async () => read.mock.calls.length >= 2)
    await expect(readUntil(read, Boolean, { attempts: 5, intervalMs: 0 })).resolves.toBe(true)
    expect(read).toHaveBeenCalledTimes(2)
  })

  test('returns the last result after the last attempt', async () => {
    const read = mock(async () => false)
    await expect(readUntil(read, Boolean, { attempts: 3, intervalMs: 0 })).resolves.toBe(false)
    expect(read).toHaveBeenCalledTimes(3)
  })
})
