import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { setConfigRef } from '../../config'
import { Wallet } from 'ethers'
import { entryPoint08Address } from 'viem/account-abstraction'
import { fromEthersWallet } from '../seedSigner'
import { createManagedAccountTxSender } from './managedAccountTxSender'
import { createPermissionlessTxSender } from './permissionlessTxSender'
import { publishRpcTransportOptions, resetPublishPublicClient } from '../chainClient'

// The chain RPC answers every request after DELAY_MS; the bundler answers at once. With rpcTimeoutMs
// below DELAY_MS, a read through the sender's public client must fail at the timeout, not wait.
const DELAY_MS = 8_000
// viem retries a timed-out read, so a send fails after about 1.7 s at rpcTimeoutMs 150. The bound sits
// well above that and below the 8 s the stub takes, which an unconfigured client would wait out.
const FAIL_WITHIN_MS = 5_000
let rpc: ReturnType<typeof Bun.serve>
let bundler: ReturnType<typeof Bun.serve>
let rpcHits = 0

beforeAll(() => {
  rpc = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      rpcHits++
      const body = (await req.json()) as { id: number }
      // Ends when the client gives up or the server stops, so a pending reply doesn't hold teardown open.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, DELAY_MS)
        req.signal.addEventListener('abort', () => {
          clearTimeout(timer)
          resolve()
        })
      })
      return Response.json({ jsonrpc: '2.0', id: body.id, result: '0x1' })
    },
  })
  bundler = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const body = (await req.json()) as { id: number; method: string }
      const result = body.method === 'eth_supportedEntryPoints' ? [entryPoint08Address] : '0x1'
      return Response.json({ jsonrpc: '2.0', id: body.id, result })
    },
  })
})

afterAll(() => {
  rpc.stop(true)
  bundler.stop(true)
})

afterEach(() => {
  setConfigRef(null)
  resetPublishPublicClient()
  rpcHits = 0
})

const configWith = (rpcTimeoutMs?: number) =>
  setConfigRef({
    uploadApiBaseUrl: 'http://127.0.0.1:9',
    rpcUrl: `http://127.0.0.1:${rpc.port}`,
    ...(rpcTimeoutMs !== undefined && { rpcTimeoutMs }),
  })

describe('publishRpcTransportOptions', () => {
  test('carries rpcTimeoutMs and the Thirdweb secret key', () => {
    setConfigRef({
      uploadApiBaseUrl: 'http://127.0.0.1:9',
      rpcUrl: 'http://127.0.0.1:1',
      rpcTimeoutMs: 1234,
      thirdwebSecretKey: 'secret',
    })
    expect(publishRpcTransportOptions()).toEqual({
      timeout: 1234,
      fetchOptions: { headers: { 'x-secret-key': 'secret' } },
    })
  })
  test('is empty without either setting', () => {
    configWith()
    expect(publishRpcTransportOptions()).toEqual({})
  })
})

describe('rpcTimeoutMs reaches the account senders', () => {
  const signer = fromEthersWallet(new Wallet(`0x${'11'.repeat(32)}`)).signer
  const tx = { to: `0x${'44'.repeat(20)}` as const, data: '0x' as const }

  async function sendTimesOutAtRpcTimeout(build: () => Promise<{ sendTransaction: (t: typeof tx) => Promise<unknown> }>) {
    configWith(150)
    const sender = await build()
    const started = performance.now()
    await sender.sendTransaction(tx).then(
      () => {
        throw new Error('expected the send to fail')
      },
      () => {},
    )
    expect(rpcHits).toBeGreaterThan(0)
    // Without the setting the first RPC read waits for viem's 10 s default (the stub answers after 8 s).
    expect(performance.now() - started).toBeLessThan(FAIL_WITHIN_MS)
  }

  test('ManagedAccount sender: a send times out at rpcTimeoutMs', async () => {
    await sendTimesOutAtRpcTimeout(() =>
      createManagedAccountTxSender({
        signer,
        bundlerUrl: `http://127.0.0.1:${bundler.port}`,
        factoryAddress: `0x${'22'.repeat(20)}`,
        managedAddress: `0x${'33'.repeat(20)}`,
      }),
    )
  }, 15_000)

  test('7702 sender: a send times out at rpcTimeoutMs', async () => {
    await sendTimesOutAtRpcTimeout(() =>
      createPermissionlessTxSender({ signer, bundlerUrl: `http://127.0.0.1:${bundler.port}`, sponsored: false }),
    )
  }, 15_000)
})
