import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'

// thirdweb's sendTransaction is replaced by a real fetch to `failingUrl`, standing in for the
// request inside thirdweb that gets no response. The probes Seed makes afterwards go to fake
// services on this machine.

let failingUrl = ''
let fetchError: unknown
// When set, thirdweb's send throws this in place of the real fetch error.
let thrown: Error | undefined
mock.module('thirdweb', () => ({
  prepareTransaction: (opts: unknown) => opts,
  sendTransaction: async () => {
    if (thrown) throw thrown
    await fetch(failingUrl, { method: 'POST', body: '{}' }).catch((e: unknown) => {
      fetchError = e
      throw e
    })
    return { transactionHash: `0x${'11'.repeat(32)}` }
  },
  deploySmartAccount: mock(async () => {}),
  getContract: mock(() => ({})),
  defineChain: (chain: unknown) => chain,
  createThirdwebClient: (opts: { clientId?: string }) => ({ clientId: opts.clientId ?? 'cid' }),
}))
mock.module('thirdweb/chains', () => ({
  optimismSepolia: { id: 11155420, name: 'OP Sepolia' },
  defineChain: (chain: unknown) => chain,
}))

const { setConfigRef } = await import('../../config')
const { PublishServiceUnreachableError } = await import('../../errors')
const { attemptStatusAfterFailedSend } = await import('../../services/publish/actors/sendAttested')
const { fromThirdwebAccount } = await import('./thirdwebAccount')

const answering = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ jsonrpc: '2.0', id: 1, result: '0xaa37dc' }) })
const answeringUrl = `http://127.0.0.1:${answering.port}`
afterAll(() => {
  answering.stop(true)
})

function deadUrl(): string {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') })
  const url = `http://127.0.0.1:${server.port}`
  server.stop(true)
  return url
}

const account = {
  address: '0x0000000000000000000000000000000000000001',
  signMessage: async () => '0x',
} as unknown as import('thirdweb/wallets').Account
const tx = { to: `0x${'1'.repeat(40)}` as const, data: '0x' as const }

const config = (rpcUrl: string, bundlerUrl: string) =>
  setConfigRef({
    uploadApiBaseUrl: 'http://127.0.0.1:9',
    thirdwebClientId: 'cid',
    rpcUrl,
    thirdweb: { bundlerUrl },
  })

const failure = async (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected the send to fail')
    },
    (e: unknown) => e,
  )

describe('a send through a thirdweb account that gets no response', () => {
  beforeEach(() => {
    failingUrl = deadUrl()
    fetchError = undefined
    thrown = undefined
  })

  test('the bundler is down: BUNDLER_UNREACHABLE, and whether it was sent is unknown', async () => {
    const bundlerUrl = failingUrl
    config(answeringUrl, bundlerUrl)
    const err = await failure(fromThirdwebAccount(account).txSender.sendTransaction(tx))
    expect(err).toBeInstanceOf(PublishServiceUnreachableError)
    expect(err).toMatchObject({ code: 'BUNDLER_UNREACHABLE', userOpSent: undefined })
    expect((err as InstanceType<typeof PublishServiceUnreachableError>).url.replace(/\/$/, '')).toBe(bundlerUrl)
    expect((err as Error).cause).toBe(fetchError)
    expect(attemptStatusAfterFailedSend(err)).toBeUndefined()
  })

  test('the chain RPC is down: RPC_UNREACHABLE', async () => {
    const rpcUrl = failingUrl
    config(rpcUrl, answeringUrl)
    const err = await failure(fromThirdwebAccount(account).txSender.sendTransaction(tx))
    expect(err).toMatchObject({ code: 'RPC_UNREACHABLE', userOpSent: undefined })
  })

  test('both answer when asked again: the original error, uncoded', async () => {
    config(answeringUrl, answeringUrl)
    const err = await failure(fromThirdwebAccount(account).txSender.sendTransaction(tx))
    expect(err).toBe(fetchError)
  })

  // Bun 1.3's fetch throws a plain Error with a code where Bun 1.4 throws a TypeError. These cases
  // throw that shape directly, so they check it under any Bun.
  test.each([
    ['refused or no DNS', 'ConnectionRefused'],
    ['socket closed', 'ECONNRESET'],
  ])("Bun 1.3's connection error (%s) counts as no response", async (_label, code) => {
    thrown = Object.assign(new Error('Unable to connect. Is the computer able to access the url?'), { code })
    config(failingUrl, answeringUrl)
    const err = await failure(fromThirdwebAccount(account).txSender.sendTransaction(tx))
    expect(err).toMatchObject({ code: 'RPC_UNREACHABLE', cause: thrown })
  })
})
