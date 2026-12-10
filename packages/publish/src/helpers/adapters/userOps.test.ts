import { afterAll, describe, expect, test } from 'bun:test'
import type { Hash } from 'viem'
import { bundlerFeesPerGas, CALL_GAS_HEADROOM_BPS, sendUserOpWithHeadroom, type UserOpClient } from './userOps'

let pimlicoAnswers = true
/** Set to answer the next request with this HTTP status and no JSON-RPC body. */
let failNextWith: number | undefined
const methods: string[] = []
const bundler = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: async (req) => {
    const { id, method } = (await req.json()) as { id: number; method: string }
    methods.push(method)
    if (failNextWith !== undefined) {
      const status = failNextWith
      failNextWith = undefined
      return new Response('bad gateway', { status })
    }
    if (!pimlicoAnswers) {
      return Response.json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
    }
    return Response.json({
      jsonrpc: '2.0',
      id,
      result: {
        slow: { maxFeePerGas: '0x1', maxPriorityFeePerGas: '0x1' },
        standard: { maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x2' },
        fast: { maxFeePerGas: '0x64', maxPriorityFeePerGas: '0xa' },
      },
    })
  },
})
const bundlerUrl = `http://127.0.0.1:${bundler.port}`
afterAll(() => {
  bundler.stop(true)
})

const chainFees = async () => ({ maxFeePerGas: 7n, maxPriorityFeePerGas: 3n })

describe('bundlerFeesPerGas', () => {
  test("uses the bundler's fast price when it answers pimlico_getUserOperationGasPrice", async () => {
    pimlicoAnswers = true
    await expect(bundlerFeesPerGas(bundlerUrl, chainFees)()).resolves.toEqual({
      maxFeePerGas: 100n,
      maxPriorityFeePerGas: 10n,
    })
  })

  test("falls back to the chain's estimate for a bundler without the method, and stops asking", async () => {
    pimlicoAnswers = false
    methods.length = 0
    const fees = bundlerFeesPerGas(bundlerUrl, chainFees)
    await expect(fees()).resolves.toEqual({ maxFeePerGas: 7n, maxPriorityFeePerGas: 3n })
    await expect(fees()).resolves.toEqual({ maxFeePerGas: 7n, maxPriorityFeePerGas: 3n })
    expect(methods).toEqual(['pimlico_getUserOperationGasPrice'])
  })

  // Batch 16 item 16
  test('an HTTP error falls back once and asks the bundler again next time', async () => {
    pimlicoAnswers = true
    methods.length = 0
    failNextWith = 502
    const fees = bundlerFeesPerGas(bundlerUrl, chainFees)
    await expect(fees()).resolves.toEqual({ maxFeePerGas: 7n, maxPriorityFeePerGas: 3n })
    await expect(fees()).resolves.toEqual({ maxFeePerGas: 100n, maxPriorityFeePerGas: 10n })
    expect(methods).toEqual(['pimlico_getUserOperationGasPrice', 'pimlico_getUserOperationGasPrice'])
  })

  test('an unreachable bundler falls back to the chain estimate', async () => {
    await expect(bundlerFeesPerGas('http://127.0.0.1:9', chainFees)()).resolves.toEqual({
      maxFeePerGas: 7n,
      maxPriorityFeePerGas: 3n,
    })
  })
})

const TX_HASH = `0x${'cd'.repeat(32)}` as Hash
const TO = '0x1111111111111111111111111111111111111111' as const

function client(success = true) {
  const sent: Parameters<UserOpClient['sendUserOperation']>[0][] = []
  const c: UserOpClient = {
    estimateUserOperationGas: async () => ({
      callGasLimit: 100_000n,
      verificationGasLimit: 50_000n,
      preVerificationGas: 40_000n,
    }),
    sendUserOperation: async (args) => {
      sent.push(args)
      return `0x${'ab'.repeat(32)}` as Hash
    },
    waitForUserOperationReceipt: async () => ({ success, receipt: { transactionHash: TX_HASH } }),
  }
  return { c, sent }
}

describe('sendUserOpWithHeadroom', () => {
  test('a nonce key is sent at sequence 0, to the estimate and the UserOp', async () => {
    const calls: Array<{ nonce?: bigint }> = []
    const client = {
      estimateUserOperationGas: async (args: { nonce?: bigint }) => {
        calls.push(args)
        return { callGasLimit: 100n, verificationGasLimit: 1n, preVerificationGas: 1n }
      },
      sendUserOperation: async (args: { nonce?: bigint }) => {
        calls.push(args)
        return '0x01' as Hash
      },
      waitForUserOperationReceipt: async () => ({ success: true, receipt: { transactionHash: '0x02' as Hash } }),
    } satisfies UserOpClient
    await sendUserOpWithHeadroom(client, { to: `0x${'1'.repeat(40)}`, data: '0x', nonceKey: 5n }, '0xsender', { bundlerUrl })
    expect(calls.map((c) => c.nonce)).toEqual([5n << 64n, 5n << 64n])
  })

  test('sends the estimate with callGasLimit raised by the headroom', async () => {
    const { c, sent } = client()
    await expect(sendUserOpWithHeadroom(c, { to: TO, data: '0x1234' }, TO, { bundlerUrl })).resolves.toBe(TX_HASH)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      calls: [{ to: TO, data: '0x1234', value: 0n }],
      callGasLimit: (100_000n * CALL_GAS_HEADROOM_BPS) / 10_000n,
      verificationGasLimit: 50_000n,
      preVerificationGas: 40_000n,
    })
  })

  test('a tx.gas above the raised estimate wins', async () => {
    const { c, sent } = client()
    await sendUserOpWithHeadroom(c, { to: TO, data: '0x', gas: 500_000n }, TO, { bundlerUrl })
    expect(sent[0]!.callGasLimit).toBe(500_000n)
  })

  test('throws when the UserOp fails inside a successful bundle', async () => {
    const { c } = client(false)
    await expect(sendUserOpWithHeadroom(c, { to: TO, data: '0x' }, TO, { bundlerUrl })).rejects.toMatchObject({
      code: 'USEROP_FAILED_NO_REASON',
    })
  })
})
