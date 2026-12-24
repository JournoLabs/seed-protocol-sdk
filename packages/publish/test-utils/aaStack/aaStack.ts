import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  parseEther,
  toHex,
  zeroAddress,
  type Address,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { entryPoint06Address, entryPoint08Address } from 'viem/account-abstraction'
import { optimismSepolia } from 'viem/chains'
import { SEED_DELEGATE_ADDRESSES } from '../../src/helpers/constants'
import { ACCEPT_ALL_PAYMASTER_BYTECODE } from './acceptAllPaymaster'
import { SEED_DELEGATE_ABI, SEED_DELEGATE_BYTECODE } from './seedDelegate'
import { startRecordedRpc, type RecordedRpc } from './recordedRpc'

/** OP Sepolia block the fork is pinned to. Changing it means recording the fixture again. */
export const AA_STACK_FORK_BLOCK = 51084622
const UPSTREAM = 'https://sepolia.optimism.io'
const FIXTURE = join(import.meta.dir, 'opSepoliaFork.json')
const EAS = '0x4200000000000000000000000000000000000021' as Address

// Anvil's default dev keys: the bundler's executor and utility keys, and the paymaster's deployer.
const BUNDLER_EXECUTOR_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const BUNDLER_UTILITY_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'
const DEPLOYER_KEY = '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a'

export type PaymasterCall = { method: string; entryPoint: Address }

/** `'decline'` makes the ERC-7677 service answer every `pm_*` request with a JSON-RPC error. */
export type PaymasterMode = 'sponsor' | 'decline'

export type AaStackOptions = {
  /** The paymaster's deposit on each EntryPoint. Default 10 ETH; `0n` leaves it unfunded. */
  paymasterDepositWei?: bigint
  /** How the ERC-7677 service starts out. Default `'sponsor'`. */
  paymasterMode?: PaymasterMode
  /**
   * `false` starts anvil alone, for tests that send only EOA transactions: no Alto, paymaster or
   * Seed delegate, and `bundlerUrl` and `paymasterUrl` refuse connections. Default `true`.
   */
  bundler?: boolean
}

export type AaStack = {
  /** Switches how the ERC-7677 service answers from the next request on. */
  setPaymasterMode: (mode: PaymasterMode) => void
  /** Anvil, forked from OP Sepolia at {@link AA_STACK_FORK_BLOCK}. */
  rpcUrl: string
  /** Alto (EntryPoint v0.6 and v0.8), through a proxy that records sent UserOps. */
  bundlerUrl: string
  /** ERC-7677 service for the accept-all paymaster. */
  paymasterUrl: string
  paymaster: Address
  /**
   * `SeedPublisher7702` at its OP Sepolia address (`SEED_DELEGATE_ADDRESSES`), on the fork's EAS. The
   * fork block is before the real deploy, so the stack deploys it and copies the code there.
   */
  seedDelegate: Address
  sentUserOps: Record<string, unknown>[]
  /** The bundler's `eth_estimateUserOperationGas` answers, in order. */
  gasEstimates: Record<string, unknown>[]
  paymasterCalls: PaymasterCall[]
  setBalance: (address: Address, wei: bigint) => Promise<void>
  stop: () => Promise<void>
}

/** How often the stack's own clients and proxies look for a receipt. */
const RECEIPT_POLL_MS = 20
/** The longest a proxy holds a request for a receipt that isn't there yet. */
const RECEIPT_HOLD_MS = 5_000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function rpcAnswers(url: string, method: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }),
    })
    return 'result' in ((await res.json()) as object)
  } catch {
    return false
  }
}

async function waitFor(label: string, url: string, method: string, child: ChildProcess, log: string[]) {
  for (let i = 0; i < 600; i++) {
    if (child.exitCode !== null) throw new Error(`${label} exited (${child.exitCode}):\n${log.join('').slice(-2000)}`)
    if (await rpcAnswers(url, method)) return
    await sleep(50)
  }
  throw new Error(`${label} did not start:\n${log.join('').slice(-2000)}`)
}

type JsonRpcRequest = { id?: unknown; method?: string; params?: unknown[] }
type JsonRpcAnswer = { result?: unknown; error?: unknown }

/**
 * A proxy to a JSON-RPC server that holds a `receiptMethod` request until the receipt exists, for up
 * to RECEIPT_HOLD_MS. viem asks for a receipt right after sending, and again only a poll interval (1 s
 * on OP Sepolia) later; publish's clients take that interval from the chain, so without the proxy
 * nearly every send in a stack test waits a second for a block anvil mined at once.
 */
function startReceiptHoldingProxy(
  target: string,
  receiptMethod: string,
  on: { request?: (request: JsonRpcRequest) => void; answer?: (request: JsonRpcRequest, answer: JsonRpcAnswer) => void } = {},
) {
  const forward = async (body: unknown) => {
    const res = await fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return res.json()
  }
  const answer = async (request: JsonRpcRequest): Promise<JsonRpcAnswer> => {
    on.request?.(request)
    // performance.now(): the tests fix Date
    const deadline = performance.now() + RECEIPT_HOLD_MS
    let out = (await forward(request)) as JsonRpcAnswer
    while (request.method === receiptMethod && !out.error && !out.result && performance.now() < deadline) {
      await sleep(RECEIPT_POLL_MS)
      out = (await forward(request)) as JsonRpcAnswer
    }
    on.answer?.(request, out)
    return out
  }
  return Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) => {
      const body = (await request.json()) as JsonRpcRequest | JsonRpcRequest[]
      return Response.json(Array.isArray(body) ? await Promise.all(body.map(answer)) : await answer(body))
    },
  })
}

function freePort(): number {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() })
  const port = server.port!
  server.stop(true)
  return port
}

function startProcess(command: string, args: string[]): { child: ChildProcess; log: string[] } {
  const log: string[] = []
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout?.on('data', (d) => log.push(String(d)))
  child.stderr?.on('data', (d) => log.push(String(d)))
  return { child, log }
}

async function stopProcess(child: ChildProcess) {
  if (child.exitCode !== null) return
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGTERM')
  await Promise.race([exited, sleep(5000)])
  if (child.exitCode === null) child.kill('SIGKILL')
}

/** Throws with install instructions when anvil (Foundry) isn't on PATH. */
export function assertAnvilInstalled() {
  const probe = spawnSync('anvil', ['--version'], { encoding: 'utf8' })
  if (probe.status !== 0) {
    throw new Error(
      'These tests need anvil from Foundry (https://getfoundry.sh): curl -L https://foundry.paradigm.xyz | bash && foundryup',
    )
  }
}

/**
 * A local ERC-4337 stack with no network: anvil forked from OP Sepolia, whose upstream is a
 * replay of `opSepoliaFork.json`; Alto bundling for the canonical EntryPoint v0.6 and v0.8; and an
 * accept-all paymaster behind an ERC-7677 service. The fork has the real ManagedAccount factory,
 * EntryPoints and Simple7702Account at their OP Sepolia addresses.
 *
 * With `SEED_AA_STACK_RECORD=1` (and `SEED_LIVE_NETWORK_TESTS=1` to lift the network guard) the
 * fork reads OP Sepolia and rewrites the fixture. Record again after changing the pinned block or
 * when a test reaches state the fixture lacks; replay reports those reads in `misses`.
 */
export async function startAaStack(options: AaStackOptions = {}): Promise<AaStack & { forkMisses: string[] }> {
  const paymasterDepositWei = options.paymasterDepositWei ?? parseEther('10')
  let paymasterMode: PaymasterMode = options.paymasterMode ?? 'sponsor'
  assertAnvilInstalled()
  const record = process.env.SEED_AA_STACK_RECORD === '1'
  const upstream: RecordedRpc = startRecordedRpc({
    fixturePath: FIXTURE,
    mode: record ? 'record' : 'replay',
    upstream: UPSTREAM,
    forkBlock: AA_STACK_FORK_BLOCK,
  })

  const anvilPort = freePort()
  const anvilUrl = `http://127.0.0.1:${anvilPort}`
  const anvil = startProcess('anvil', [
    '--port', String(anvilPort),
    '--fork-url', upstream.url,
    '--fork-block-number', String(AA_STACK_FORK_BLOCK),
    '--fork-chain-id', String(optimismSepolia.id),
    '--no-storage-caching',
    '--silent',
  ])
  const children = [anvil.child]

  const servers: { stop: (closeActiveConnections?: boolean) => unknown }[] = []

  const stopAll = async () => {
    for (const server of servers) server.stop(true)
    for (const child of children.reverse()) await stopProcess(child)
    await upstream.stop()
  }

  try {
    await waitFor('anvil', anvilUrl, 'eth_chainId', anvil.child, anvil.log)
    // Alto looks for a UserOp's receipt in logs from about 2,000 blocks back, which on a fresh fork
    // reaches blocks before it, at the upstream. Local blocks past that keep the search local.
    await fetch(anvilUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'anvil_mine', params: [toHex(4096)] }),
    })

    const publicClient = createPublicClient({
      chain: optimismSepolia,
      transport: http(anvilUrl),
      pollingInterval: RECEIPT_POLL_MS,
    })
    const setBalance = async (address: Address, wei: bigint) => {
      await publicClient.request({
        method: 'anvil_setBalance' as never,
        params: [address, toHex(wei)] as never,
      })
    }
    const rpcProxy = startReceiptHoldingProxy(anvilUrl, 'eth_getTransactionReceipt')
    servers.push(rpcProxy)
    const rpcUrl = `http://127.0.0.1:${rpcProxy.port}`

    if (options.bundler === false) {
      const refused = `http://127.0.0.1:${freePort()}`
      return {
        rpcUrl,
        bundlerUrl: refused,
        paymasterUrl: refused,
        paymaster: zeroAddress,
        seedDelegate: zeroAddress,
        sentUserOps: [],
        gasEstimates: [],
        paymasterCalls: [],
        setPaymasterMode: () => {},
        forkMisses: upstream.misses,
        setBalance,
        stop: stopAll,
      }
    }

    const altoPort = freePort()
    const altoUrl = `http://127.0.0.1:${altoPort}/rpc`
    const altoBin = join(dirname(createRequire(import.meta.url).resolve('@pimlico/alto/package.json')), 'esm/cli/alto.js')
    const alto = startProcess('node', [
      altoBin,
      '--rpc-url', anvilUrl,
      '--entrypoints', `${entryPoint06Address},${entryPoint08Address}`,
      '--executor-private-keys', BUNDLER_EXECUTOR_KEY,
      '--utility-private-key', BUNDLER_UTILITY_KEY,
      '--chain-type', 'op-stack',
      '--safe-mode', 'false',
      // Alto's defaults look for new UserOps and mined bundles about once a second
      '--min-bundle-interval', '20',
      '--max-bundle-interval', '50',
      '--block-polling-interval', '50',
      '--port', String(altoPort),
    ])
    children.push(alto.child)
    await waitFor('alto', altoUrl, 'eth_supportedEntryPoints', alto.child, alto.log)

    const deployer = createWalletClient({
      account: privateKeyToAccount(DEPLOYER_KEY),
      chain: optimismSepolia,
      transport: http(anvilUrl),
    })
    const deployHash = await deployer.deployContract({
      abi: [],
      bytecode: ACCEPT_ALL_PAYMASTER_BYTECODE,
    })
    const paymaster = (await publicClient.waitForTransactionReceipt({ hash: deployHash })).contractAddress!

    const delegateHash = await deployer.deployContract({
      abi: SEED_DELEGATE_ABI,
      bytecode: SEED_DELEGATE_BYTECODE,
      args: [EAS],
    })
    const deployedDelegate = (await publicClient.waitForTransactionReceipt({ hash: delegateHash })).contractAddress!
    const seedDelegate = SEED_DELEGATE_ADDRESSES[optimismSepolia.id]!
    await publicClient.request({
      method: 'anvil_setCode' as never,
      params: [seedDelegate, await publicClient.getCode({ address: deployedDelegate })] as never,
    })

    for (const entryPoint of paymasterDepositWei > 0n ? [entryPoint06Address, entryPoint08Address] : []) {
      const hash = await deployer.writeContract({
        address: entryPoint,
        abi: parseAbi(['function depositTo(address account) payable']),
        functionName: 'depositTo',
        args: [paymaster],
        value: paymasterDepositWei,
      })
      await publicClient.waitForTransactionReceipt({ hash })
    }

    const sentUserOps: Record<string, unknown>[] = []
    const gasEstimates: Record<string, unknown>[] = []
    const bundlerProxy = startReceiptHoldingProxy(altoUrl, 'eth_getUserOperationReceipt', {
      request: ({ method, params }) => {
        if (method === 'eth_sendUserOperation') sentUserOps.push(params![0] as Record<string, unknown>)
      },
      answer: ({ method }, { result }) => {
        if (method === 'eth_estimateUserOperationGas' && result) gasEstimates.push(result as Record<string, unknown>)
      },
    })
    servers.push(bundlerProxy)

    const paymasterCalls: PaymasterCall[] = []
    const paymasterService = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (request) => {
        const { id, method, params } = (await request.json()) as { id: unknown; method: string; params: unknown[] }
        const entryPoint = params[1] as Address
        paymasterCalls.push({ method, entryPoint })
        if (paymasterMode === 'decline') {
          return Response.json({ jsonrpc: '2.0', id, error: { code: -32000, message: 'sponsorship declined' } })
        }
        const result =
          entryPoint.toLowerCase() === entryPoint06Address.toLowerCase()
            ? { paymasterAndData: paymaster }
            : {
                paymaster,
                paymasterData: '0x',
                paymasterVerificationGasLimit: toHex(100_000),
                paymasterPostOpGasLimit: toHex(50_000),
              }
        return Response.json({ jsonrpc: '2.0', id, result })
      },
    })

    servers.push(paymasterService)

    return {
      rpcUrl,
      bundlerUrl: `http://127.0.0.1:${bundlerProxy.port}`,
      paymasterUrl: `http://127.0.0.1:${paymasterService.port}`,
      paymaster,
      seedDelegate,
      sentUserOps,
      gasEstimates,
      paymasterCalls,
      setPaymasterMode: (mode) => {
        paymasterMode = mode
      },
      forkMisses: upstream.misses,
      setBalance,
      stop: stopAll,
    }
  } catch (err) {
    await stopAll()
    throw err
  }
}
