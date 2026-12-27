import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Wallet } from 'ethers'
import { keccak256, toHex } from 'viem'
import { entryPoint08Address } from 'viem/account-abstraction'
import { optimismSepolia } from 'viem/chains'
import { initPublish } from '../../config'
import { PublishGasError, PublishServiceUnreachableError } from '../../errors'
import { attemptStatusAfterFailedSend } from '../../services/publish/actors/sendAttested'
import { fromEthersWallet } from '../seedSigner'
import { createManagedAccountTxSender } from './managedAccountTxSender'
import { createPermissionlessTxSender } from './permissionlessTxSender'

// A fake chain RPC and fake bundlers on this machine. A bundler can stop answering at a given
// method: the request is held, then the server closes its connections, so the client gets no
// response at all, as when a service is down or the network drops.

const SIMPLE_7702_ACCOUNT = '0xe6cae83bde06e4c305530e199d7217f42808555b'
const HASH = `0x${'c'.repeat(64)}`

type Op = Record<string, string>
const ok = (id: number, result: unknown) => Response.json({ jsonrpc: '2.0', id, result })

const rpc = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(req) {
    const { id, method, params } = (await req.json()) as { id: number; method: string; params: unknown[] }
    switch (method) {
      case 'eth_chainId':
        return ok(id, toHex(optimismSepolia.id))
      case 'eth_getCode':
        return ok(id, `0xef0100${SIMPLE_7702_ACCOUNT.slice(2)}`)
      case 'eth_getTransactionCount':
        return ok(id, '0x3')
      case 'eth_getBlockByNumber':
        return ok(id, { number: '0x10', baseFeePerGas: '0x1', timestamp: '0x1', transactions: [] })
      case 'eth_maxPriorityFeePerGas':
      case 'eth_gasPrice':
        return ok(id, '0x1')
      case 'eth_call': {
        const data = (params as Array<{ data?: string; input?: string }>)[0]!
        const key = BigInt(`0x${(data.data ?? data.input)!.slice(10 + 64, 10 + 128)}`)
        return ok(id, toHex(key << 64n, { size: 32 }))
      }
      default:
        return Response.json({ jsonrpc: '2.0', id, error: { code: -32601, message: `no ${method}` } })
    }
  },
})
const rpcUrl = `http://127.0.0.1:${rpc.port}`

/** A bundler that answers until `silentAt`, then holds that request and drops every connection. */
function bundler(silentAt?: string) {
  const sent: Op[] = []
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const { id, method, params } = (await req.json()) as { id: number; method: string; params: unknown[] }
      if (method === silentAt) {
        return new Promise<Response>(() => {
          setTimeout(() => server.stop(true), 20)
        })
      }
      switch (method) {
        case 'eth_supportedEntryPoints':
          return ok(id, [entryPoint08Address])
        case 'eth_estimateUserOperationGas':
          return ok(id, { callGasLimit: '0x10000', verificationGasLimit: '0x10000', preVerificationGas: '0x10000' })
        case 'eth_sendUserOperation':
          sent.push((params as Op[])[0]!)
          return ok(id, HASH)
        default:
          return Response.json({ jsonrpc: '2.0', id, error: { code: -32601, message: `no ${method}` } })
      }
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, sent, stop: () => server.stop(true) }
}

/** A URL nothing listens on. */
function deadUrl(path = ''): string {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') })
  const url = `http://127.0.0.1:${server.port}${path}`
  server.stop(true)
  return url
}

const signer = fromEthersWallet(new Wallet(keccak256(toHex('seed unreachable sender')))).signer
const tx = { to: `0x${'1'.repeat(40)}` as const, data: '0x' as const, nonceKey: 0x5eedn }

const unreachable = async (promise: Promise<unknown>): Promise<PublishServiceUnreachableError> => {
  const err = await promise.then(
    () => {
      throw new Error('expected the send to fail')
    },
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(PublishServiceUnreachableError)
  return err as PublishServiceUnreachableError
}

beforeAll(() => {
  initPublish({ chain: optimismSepolia, rpcUrl, uploadApiBaseUrl: 'http://127.0.0.1:9' })
})
afterAll(() => {
  rpc.stop(true)
})

describe('a permissionless send when a service gives no response', () => {
  test('a bundler down before the UserOp is sent: BUNDLER_UNREACHABLE, not sent', async () => {
    const bundlerUrl = deadUrl()
    const sender = await createPermissionlessTxSender({ signer, bundlerUrl, sponsored: false })
    const err = await unreachable(sender.sendTransaction(tx))
    expect(err.code).toBe('BUNDLER_UNREACHABLE')
    expect(err.url.replace(/\/$/, '')).toBe(bundlerUrl)
    expect(err.userOpSent).toBe(false)
    expect(err.cause).toBeDefined()
    expect(attemptStatusAfterFailedSend(err)).toBe('notSent')
  })

  test('a bundler that stops answering after it took the UserOp: sent, so the attempt stays open', async () => {
    const b = bundler('eth_getUserOperationReceipt')
    const sender = await createPermissionlessTxSender({ signer, bundlerUrl: b.url, sponsored: false })
    const err = await unreachable(sender.sendTransaction(tx))
    expect(b.sent).toHaveLength(1)
    expect(err.code).toBe('BUNDLER_UNREACHABLE')
    expect(err.userOpSent).toBe(true)
    expect(attemptStatusAfterFailedSend(err)).toBeUndefined()
  })

  test('no answer to eth_sendUserOperation: whether it was sent is unknown', async () => {
    const b = bundler('eth_sendUserOperation')
    const sender = await createPermissionlessTxSender({ signer, bundlerUrl: b.url, sponsored: false })
    const err = await unreachable(sender.sendTransaction(tx))
    expect(err.code).toBe('BUNDLER_UNREACHABLE')
    expect(err.userOpSent).toBeUndefined()
    expect(attemptStatusAfterFailedSend(err)).toBeUndefined()
  })

  test('a chain RPC down before the send: RPC_UNREACHABLE, not sent', async () => {
    const b = bundler()
    const downRpc = deadUrl()
    initPublish({ chain: optimismSepolia, rpcUrl: downRpc, uploadApiBaseUrl: 'http://127.0.0.1:9' })
    try {
      const sender = await createPermissionlessTxSender({ signer, bundlerUrl: b.url, sponsored: false })
      const err = await unreachable(sender.sendTransaction(tx))
      expect(err.code).toBe('RPC_UNREACHABLE')
      expect(err.url.replace(/\/$/, '')).toBe(downRpc)
      expect(err.userOpSent).toBe(false)
      expect(b.sent).toHaveLength(0)
    } finally {
      initPublish({ chain: optimismSepolia, rpcUrl, uploadApiBaseUrl: 'http://127.0.0.1:9' })
      b.stop()
    }
  })

  test("the URL leaves out the bundler's API key and client id", async () => {
    const bundlerUrl = deadUrl('/v2/0123456789abcdef0123456789abcdef/rpc?apikey=pim_secret123&chain=11155420')
    const sender = await createPermissionlessTxSender({ signer, bundlerUrl, sponsored: false })
    const err = await unreachable(sender.sendTransaction(tx))
    expect(err.url).not.toContain('0123456789abcdef0123456789abcdef')
    expect(err.url).not.toContain('pim_secret123')
    expect(err.url).toContain('chain=11155420')
    expect(err.message).not.toContain('pim_secret123')
  })
})

describe('a ManagedAccount send when the bundler gives no response', () => {
  const managed = (bundlerUrl: string) =>
    createManagedAccountTxSender({
      signer,
      bundlerUrl,
      sponsored: false,
      managedAddress: `0x${'7'.repeat(40)}`,
      factoryAddress: `0x${'8'.repeat(40)}`,
    })

  test('down at the gas estimate: not sent', async () => {
    const bundlerUrl = deadUrl()
    const err = await unreachable((await managed(bundlerUrl)).sendTransaction(tx))
    expect(err.code).toBe('BUNDLER_UNREACHABLE')
    expect(err.userOpSent).toBe(false)
    expect(attemptStatusAfterFailedSend(err)).toBe('notSent')
  })

  test('silent after it took the UserOp: sent', async () => {
    const b = bundler('eth_getUserOperationReceipt')
    const err = await unreachable((await managed(b.url)).sendTransaction(tx))
    expect(b.sent).toHaveLength(1)
    expect(err.code).toBe('BUNDLER_UNREACHABLE')
    expect(err.userOpSent).toBe(true)
  })
})

describe('a sponsored ManagedAccount send when the paymaster fails', () => {
  const sponsored = (bundlerUrl: string, paymasterUrl?: string) =>
    createManagedAccountTxSender({
      signer,
      bundlerUrl,
      paymasterUrl,
      managedAddress: `0x${'7'.repeat(40)}`,
      factoryAddress: `0x${'8'.repeat(40)}`,
    })
  const failure = async (sender: ReturnType<typeof sponsored>): Promise<Error> =>
    (await sender).sendTransaction(tx).then(
      () => {
        throw new Error('expected the send to fail')
      },
      (e: Error) => e,
    )
  /** An ERC-7677 paymaster that answers every request with a JSON-RPC error. */
  const refusing = () =>
    Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const { id } = (await req.json()) as { id: number }
        return Response.json({ jsonrpc: '2.0', id, error: { code: -32000, message: 'policy refused' } })
      },
    })

  test('a refusal: SPONSOR_DECLINED, not sent', async () => {
    const b = bundler()
    const paymaster = refusing()
    try {
      const err = await failure(sponsored(b.url, `http://127.0.0.1:${paymaster.port}`))
      expect(err).toBeInstanceOf(PublishGasError)
      expect((err as PublishGasError).code).toBe('SPONSOR_DECLINED')
      expect((err as PublishGasError).address).toBe(`0x${'7'.repeat(40)}`)
      expect(b.sent).toHaveLength(0)
      expect(attemptStatusAfterFailedSend(err)).toBe('notSent')
    } finally {
      paymaster.stop(true)
      b.stop()
    }
  })

  test('no response: SPONSOR_UNREACHABLE, not sent', async () => {
    const b = bundler()
    try {
      const err = await failure(sponsored(b.url, deadUrl()))
      expect(err).toBeInstanceOf(PublishGasError)
      expect((err as PublishGasError).code).toBe('SPONSOR_UNREACHABLE')
      expect(b.sent).toHaveLength(0)
      expect(attemptStatusAfterFailedSend(err)).toBe('notSent')
    } finally {
      b.stop()
    }
  })

  test("with the bundler's URL for the paymaster, an error can't be told apart and stays generic", async () => {
    const b = bundler()
    try {
      const err = await failure(sponsored(b.url))
      expect(err).not.toBeInstanceOf(PublishGasError)
      expect(err.message).toContain('support EntryPoint v0.6')
    } finally {
      b.stop()
    }
  })
})
