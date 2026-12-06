import {
  createPublicClient,
  http,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from 'viem'
import { getPublishConfig } from '../config'
import { PublishServiceUnreachableError, PublishTransactionRevertedError } from '../errors'
import { getPublishRpcUrl, getPublishViemChain } from './chainConfig'
import { redactServiceUrl } from './serviceUnreachable'

type PublishPublicClient = PublicClient

let _client: PublishPublicClient | null = null
let _clientKey: string | null = null

/** viem's default request timeout, used when `PublishConfig.rpcTimeoutMs` is unset. */
const VIEM_DEFAULT_TIMEOUT_MS = 10_000

/**
 * When the oldest request since the client's last response was made, or `null` when every request
 * has been answered. Any HTTP response counts, error statuses included.
 */
type RpcSilence = { unansweredSince: number | null }

let _silence: RpcSilence = { unansweredSince: null }

function publishRpcTimeoutMs(): number | undefined {
  try {
    return getPublishConfig().rpcTimeoutMs
  } catch {
    return undefined
  }
}

function publishRpcFetchOptions(): { headers: { 'x-secret-key': string } } | undefined {
  try {
    const secret = getPublishConfig().thirdwebSecretKey
    if (!secret) return undefined
    return { headers: { 'x-secret-key': secret } }
  } catch {
    return undefined
  }
}

/**
 * Options for an `http()` transport to the publish chain's RPC: `PublishConfig.rpcTimeoutMs` as
 * `timeout` and the Thirdweb secret key as a request header. Every client that reads the publish
 * RPC takes these, so a read doesn't fall back to viem's 10 s default.
 */
export function publishRpcTransportOptions(): { timeout?: number; fetchOptions?: { headers: { 'x-secret-key': string } } } {
  const fetchOptions = publishRpcFetchOptions()
  const timeout = publishRpcTimeoutMs()
  return {
    ...(fetchOptions && { fetchOptions }),
    ...(timeout !== undefined && { timeout }),
  }
}

function createPublishPublicClient(): PublishPublicClient {
  const chain = getPublishViemChain()
  const rpcUrl = getPublishRpcUrl()
  const silence = _silence
  return createPublicClient({
    chain,
    transport: http(rpcUrl, {
      ...publishRpcTransportOptions(),
      onFetchRequest: () => {
        silence.unansweredSince ??= performance.now()
      },
      onFetchResponse: () => {
        silence.unansweredSince = null
      },
    }),
  })
}

/**
 * Viem public client for reads / receipts on the configured publish chain.
 */
export function getPublishPublicClient(): PublishPublicClient {
  const chain = getPublishViemChain()
  const rpcUrl = getPublishRpcUrl()
  let secret = ''
  try {
    secret = getPublishConfig().thirdwebSecretKey ?? ''
  } catch {
    secret = ''
  }
  const key = `${chain.id}:${rpcUrl}:${secret ? '1' : '0'}:${secret}:${publishRpcTimeoutMs() ?? ''}`
  if (!_client || _clientKey !== key) {
    _clientKey = key
    _silence = { unansweredSince: null }
    _client = createPublishPublicClient()
  }
  return _client
}

/** Reset cached client (tests). */
export function resetPublishPublicClient(): void {
  _client = null
  _clientKey = null
}

/**
 * Waits for `transactionHash` to be mined and returns its receipt. A receipt that isn't found yet
 * keeps it waiting, up to viem's 180 s timeout.
 *
 * viem drops the errors of the requests it polls with, so an RPC that stops answering would
 * otherwise hold the wait until that timeout. Once a request has gone unanswered for three request
 * timeouts (`PublishConfig.rpcTimeoutMs`, default 10 s, so 30 s), with no response to any request
 * since, the wait fails instead. viem's polling goes on in the background until it finds the
 * receipt or times out.
 *
 * @throws PublishTransactionRevertedError when the transaction reverted. A successful receipt
 * only covers the outer transaction: for a sponsored (relayed) send, check the receipt's logs to
 * confirm the inner call did what it should.
 * @throws PublishServiceUnreachableError `RPC_UNREACHABLE` when the RPC stopped answering. The
 * transaction may still land.
 */
export async function waitForPublishReceipt(transactionHash: Hex): Promise<TransactionReceipt> {
  const client = getPublishPublicClient()
  const silence = _silence
  const limitMs = 3 * (publishRpcTimeoutMs() ?? VIEM_DEFAULT_TIMEOUT_MS)
  const wait = client.waitForTransactionReceipt({ hash: transactionHash })
  let timer: ReturnType<typeof setInterval> | undefined
  const unreachable = new Promise<never>((_, reject) => {
    timer = setInterval(() => {
      const since = silence.unansweredSince
      if (since === null || performance.now() - since < limitMs) return
      const url = getPublishRpcUrl()
      reject(
        new PublishServiceUnreachableError(
          'RPC_UNREACHABLE',
          redactServiceUrl(url),
          undefined,
          new Error(`No response from the RPC for ${limitMs} ms while waiting for ${transactionHash}`),
        ),
      )
    }, Math.min(1_000, limitMs / 3))
  })
  let receipt: TransactionReceipt
  try {
    receipt = await Promise.race([wait, unreachable])
  } finally {
    clearInterval(timer)
    wait.catch(() => {})
  }
  if (receipt.status === 'reverted') throw new PublishTransactionRevertedError(transactionHash, receipt)
  return receipt
}

/**
 * Calls `read` until `accept` passes on its result, up to `attempts` times, and returns the last
 * result either way. For reads right after a receipt: a load-balanced RPC can serve them from a
 * node that has not seen the receipt's block yet, and pinning `blockNumber` does not help there.
 */
export async function readUntil<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  { attempts = 5, intervalMs = 2_000 }: { attempts?: number; intervalMs?: number } = {},
): Promise<T> {
  let value = await read()
  for (let i = 1; i < attempts && !accept(value); i++) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
    value = await read()
  }
  return value
}

export async function isContractDeployed(address: string): Promise<boolean> {
  const code = await getPublishPublicClient().getBytecode({
    address: address as Address,
  })
  return !!code && code !== '0x'
}

/** EIP-7702 delegation designator: an EOA's code is `0xef0100` + the delegate's address. */
const EIP7702_DELEGATION_PREFIX = '0xef0100'

/**
 * What is at an address: nothing, an EOA delegating with EIP-7702 (still an EOA: it signs and
 * attests as itself), or a contract.
 */
export function accountCodeKind(code: string | undefined | null): 'none' | 'eip7702-delegated' | 'contract' {
  if (!code || code === '0x') return 'none'
  if (code.toLowerCase().startsWith(EIP7702_DELEGATION_PREFIX)) return 'eip7702-delegated'
  return 'contract'
}

/** The address an EIP-7702 delegated EOA's code points at, lower-cased; `undefined` for other code. */
export function delegationTarget(code: string | undefined | null): Address | undefined {
  if (accountCodeKind(code) !== 'eip7702-delegated') return undefined
  return `0x${code!.slice(EIP7702_DELEGATION_PREFIX.length, EIP7702_DELEGATION_PREFIX.length + 40).toLowerCase()}` as Address
}

export async function getAccountCodeKind(address: string): Promise<ReturnType<typeof accountCodeKind>> {
  const code = await getPublishPublicClient().getBytecode({ address: address as Address })
  return accountCodeKind(code)
}

/** The chain head, or null when it can't be read. */
export async function getPublishBlockNumber(): Promise<bigint | null> {
  try {
    return await getPublishPublicClient().getBlockNumber()
  } catch {
    return null
  }
}

export async function getBlockTimestampMs(blockNumber: bigint): Promise<number | null> {
  try {
    const block = await getPublishPublicClient().getBlock({ blockNumber })
    if (block?.timestamp != null) return Number(block.timestamp) * 1000
  } catch {
    // ignore
  }
  return null
}

const DEFAULT_DEPLOY_POLL_ATTEMPTS = 5
const DEFAULT_DEPLOY_POLL_INTERVAL_MS = 6_000

/** Polls chain bytecode until the smart account is deployed or attempts are exhausted. */
export async function pollSmartWalletDeployed(
  smartWalletAddress: string,
  attempts: number = DEFAULT_DEPLOY_POLL_ATTEMPTS,
  intervalMs: number = DEFAULT_DEPLOY_POLL_INTERVAL_MS,
): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    if (await isContractDeployed(smartWalletAddress)) {
      return true
    }
    if (i < attempts - 1) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, intervalMs)
      })
    }
  }
  return false
}
