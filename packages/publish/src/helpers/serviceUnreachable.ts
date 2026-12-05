import { PublishServiceUnreachableError, type PublishServiceUnreachableCode } from '../errors'
import { sameUrl } from './adapters/sponsorDecline'
import { errorChain } from './errorChain'

/**
 * Where a UserOp send was when a request failed: `beforeSend` (reads, estimates, paymaster data),
 * `send` (viem's `sendUserOperation`, which prepares the op and then sends it), or `receipt`
 * (waiting for the bundler's receipt, after it accepted the op).
 */
export type UserOpPhase = 'beforeSend' | 'send' | 'receipt'

type FailedRequest = { url?: string; method?: string }

const BUNDLER_METHOD = /^(eth_(sendUserOperation|estimateUserOperationGas|getUserOperationReceipt|getUserOperationByHash|supportedEntryPoints)|pimlico_)/

/**
 * The request in `err`'s causes that got no response: viem's `HttpRequestError` with no HTTP
 * status (the fetch itself failed), or viem's `TimeoutError`.
 */
function viemRequestWithNoResponse(err: unknown): FailedRequest | undefined {
  for (const e of errorChain(err)) {
    const { name, status, url, body } = e as { name?: unknown; status?: unknown; url?: unknown; body?: unknown }
    if (typeof url !== 'string') continue
    if ((name === 'HttpRequestError' && status === undefined) || name === 'TimeoutError') {
      const request = (Array.isArray(body) ? body[0] : body) as { method?: unknown } | undefined
      return { url, ...(typeof request?.method === 'string' && { method: request.method }) }
    }
  }
  return undefined
}

/**
 * Codes on the plain `Error` that Bun 1.3 `fetch` throws when it gets no response (Bun 1.4 throws
 * a `TypeError`): `ConnectionRefused` for a refused connection or a failed DNS lookup,
 * `ECONNRESET` for a closed socket. The others are the codes Bun 1.4 and Node use for the same.
 */
const NO_RESPONSE_CODES = new Set(['ConnectionRefused', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND'])

/**
 * True when `err` (or a cause) is what `fetch` throws when it gets no response: a `TypeError`
 * ("Failed to fetch", "Load failed", "fetch failed"), Bun 1.3's connection `Error`, an abort or
 * timeout, or thirdweb's abort reason `'timeout'`. Use it only around a call whose own code can't
 * throw a `TypeError`.
 */
function isFetchWithNoResponse(err: unknown): boolean {
  return errorChain(err).some((e) => {
    if (e === 'timeout') return true
    if (e instanceof TypeError) return true
    const { name, code } = e as { name?: unknown; code?: unknown }
    if (typeof code === 'string' && NO_RESPONSE_CODES.has(code)) return true
    return name === 'AbortError' || name === 'TimeoutError'
  })
}

/**
 * The coded error for a viem request in a UserOp send that got no response, or `undefined` when
 * `err` isn't one. The bundler and RPC are told apart by URL, and by JSON-RPC method when they
 * share one. A request to `paymasterUrl` alone isn't coded here: the senders report the sponsor.
 */
export function unreachableUserOpError(
  err: unknown,
  { bundlerUrl, rpcUrl, paymasterUrl, phase }: { bundlerUrl: string; rpcUrl?: string; paymasterUrl?: string; phase: UserOpPhase },
): PublishServiceUnreachableError | undefined {
  if (err instanceof PublishServiceUnreachableError) return err
  const request = viemRequestWithNoResponse(err)
  if (!request?.url) return undefined
  const { url, method } = request
  const isBundler = sameUrl(url, bundlerUrl)
  const isRpc = rpcUrl !== undefined && sameUrl(url, rpcUrl)
  if (!isBundler && !isRpc && paymasterUrl !== undefined && sameUrl(url, paymasterUrl)) return undefined
  const code: PublishServiceUnreachableCode =
    isBundler && !isRpc
      ? 'BUNDLER_UNREACHABLE'
      : isRpc && !isBundler
        ? 'RPC_UNREACHABLE'
        : method !== undefined && BUNDLER_METHOD.test(method)
          ? 'BUNDLER_UNREACHABLE'
          : 'RPC_UNREACHABLE'
  const userOpSent = phase === 'receipt' ? true : phase === 'send' && method === 'eth_sendUserOperation' ? undefined : false
  return new PublishServiceUnreachableError(code, redactServiceUrl(url), userOpSent, err)
}

const LONG_TOKEN = /^[A-Za-z0-9_-]{20,}$/
const SECRET_PARAM = /key|secret|token|auth|client|signature|password/i

/**
 * `raw` without what can hold a credential: user info, query values whose name says key, secret,
 * token, auth or client, and path segments or host labels of 20 or more letters, digits, `-` or `_`
 * (API keys and thirdweb client ids). Each is replaced with `REDACTED`.
 */
export function redactServiceUrl(raw: string): string {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return 'REDACTED'
  }
  let changed = false
  if (u.username || u.password) {
    u.username = ''
    u.password = ''
    changed = true
  }
  const labels = u.hostname.split('.')
  if (labels.some((l) => LONG_TOKEN.test(l))) {
    u.hostname = labels.map((l) => (LONG_TOKEN.test(l) ? 'REDACTED' : l)).join('.')
    changed = true
  }
  const segments = u.pathname.split('/')
  if (segments.some((s) => LONG_TOKEN.test(decodeURIComponent(s)))) {
    u.pathname = segments.map((s) => (LONG_TOKEN.test(decodeURIComponent(s)) ? 'REDACTED' : s)).join('/')
    changed = true
  }
  for (const name of [...new Set(u.searchParams.keys())]) {
    if (SECRET_PARAM.test(name)) {
      u.searchParams.set(name, 'REDACTED')
      changed = true
    }
  }
  return changed ? u.toString() : raw
}

const PROBE_TIMEOUT_MS = 5_000

/** True when a JSON-RPC `eth_chainId` POST to `url` gets no response at all. Any HTTP answer counts as one. */
async function getsNoResponse(url: string): Promise<boolean> {
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    return false
  } catch {
    return true
  }
}

/**
 * For a send whose requests Seed can't see (thirdweb's `sendTransaction` estimates, sends and waits
 * in one call): when `err` looks like a fetch with no response, asks the RPC and then the bundler
 * once each and codes the first that gets no response. `undefined` when `err` isn't a fetch
 * failure or both answer.
 */
export async function unreachableAfterProbe(
  err: unknown,
  { rpcUrl, bundlerUrl }: { rpcUrl: string; bundlerUrl: string },
): Promise<PublishServiceUnreachableError | undefined> {
  if (!isFetchWithNoResponse(err)) return undefined
  if (await getsNoResponse(rpcUrl)) {
    return new PublishServiceUnreachableError('RPC_UNREACHABLE', redactServiceUrl(rpcUrl), undefined, err)
  }
  if (await getsNoResponse(bundlerUrl)) {
    return new PublishServiceUnreachableError('BUNDLER_UNREACHABLE', redactServiceUrl(bundlerUrl), undefined, err)
  }
  return undefined
}
