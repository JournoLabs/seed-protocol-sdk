import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { BaseArweaveClient } from '../../src/ArweaveClient/BaseArweaveClient.js'
import { resetArweaveReadGatewayForTests } from '../../src/ArweaveClient/selectReadGateway.js'
import {
  getPreferredArweaveReadBaseUrls,
  setPreferredArweaveReadBaseUrls,
  setResolvedSeedGatewayEndpoints,
} from '../../src/gateway/gatewayState.js'
import {
  fetchArweaveRawBytesAcrossGateways,
  fetchArweaveRawTextAcrossGateways,
  getArweaveReadBaseUrls,
  readArweaveRawAcrossGateways,
} from '../../src/gateway/readBaseUrls.js'
import { setArweaveContentReadTransform } from '../../src/content/arweaveContent.js'
import type { ResolvedSeedGatewayEndpoints } from '../../src/types/gateway.js'
import { DEFAULT_ARWEAVE_GATEWAYS } from '../../src/constants.js'

const TX = 'JYeiPzuglpwr4cMRmCDFFmROnzXwdrDZAzg8vaZZRpY'
const PROXY = 'https://app.example.com/api/seed-gateway'

function resolved(
  overrides: Partial<ResolvedSeedGatewayEndpoints>,
): ResolvedSeedGatewayEndpoints {
  return {
    mode: 'http-gateway',
    arweaveHost: 'arweave.net',
    arweaveProtocol: 'https',
    arweaveBaseUrl: 'https://arweave.net',
    arweaveGraphqlUrl: 'https://arweave.net/graphql',
    uploadApiBaseUrl: 'https://arweave.net',
    activePath: 'http',
    publicArweaveBaseUrl: 'https://arweave.net',
    ...overrides,
  }
}

const originalBaseUrl = BaseArweaveClient.getBaseUrl()

beforeEach(() => {
  resetArweaveReadGatewayForTests()
  setPreferredArweaveReadBaseUrls([])
  setResolvedSeedGatewayEndpoints(null)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  setPreferredArweaveReadBaseUrls([])
  setResolvedSeedGatewayEndpoints(null)
  BaseArweaveClient.setHost(originalBaseUrl)
})

describe('setPreferredArweaveReadBaseUrls', () => {
  it('trims, drops trailing slashes, empties and duplicates (scheme/host case-insensitive)', () => {
    setPreferredArweaveReadBaseUrls([` ${PROXY}/ `, '', 'HTTPS://APP.EXAMPLE.COM/api/seed-gateway', 'http://127.0.0.1:1984'])
    expect(getPreferredArweaveReadBaseUrls()).toEqual([PROXY, 'http://127.0.0.1:1984'])
  })

  it('defaults a bare host to https', () => {
    setPreferredArweaveReadBaseUrls(['ar.example.com'])
    expect(getPreferredArweaveReadBaseUrls()).toEqual(['https://ar.example.com'])
  })

  it('drops a relative path when there is no browser origin', () => {
    setPreferredArweaveReadBaseUrls(['/api/seed-gateway', PROXY])
    expect(getPreferredArweaveReadBaseUrls()).toEqual([PROXY])
  })

  it('resolves a relative path against window.location.origin', () => {
    vi.stubGlobal('window', { location: { origin: 'https://app.example.com' } })
    setPreferredArweaveReadBaseUrls(['/api/seed-gateway'])
    expect(getPreferredArweaveReadBaseUrls()).toEqual([PROXY])
  })

  it('clears with an empty list', () => {
    setPreferredArweaveReadBaseUrls([PROXY])
    setPreferredArweaveReadBaseUrls([])
    expect(getPreferredArweaveReadBaseUrls()).toEqual([])
  })
})

describe('getArweaveReadBaseUrls', () => {
  it('puts preferred gateways ahead of the public list on the plain http path', () => {
    BaseArweaveClient.setHost('https://arweave.net')
    setResolvedSeedGatewayEndpoints(resolved({ activePath: 'http' }))
    setPreferredArweaveReadBaseUrls([PROXY])

    const urls = getArweaveReadBaseUrls()
    expect(urls[0]).toBe(PROXY)
    expect(urls[1]).toBe('https://arweave.net')
    expect(urls.length).toBeGreaterThan(2)
    expect(urls.every((u) => /^https:\/\//.test(u))).toBe(true)
  })

  it('puts the proxy first on http-proxy, then the public gateways, and dedupes a preferred URL equal to it', () => {
    BaseArweaveClient.setHost(PROXY)
    setResolvedSeedGatewayEndpoints(
      resolved({ activePath: 'http-proxy', arweaveHost: 'app.example.com/api/seed-gateway', arweaveBaseUrl: PROXY }),
    )
    setPreferredArweaveReadBaseUrls([PROXY])
    expect(getArweaveReadBaseUrls()).toEqual([PROXY, ...DEFAULT_ARWEAVE_GATEWAYS.map((host) => `https://${host}`)])
  })

  it('mixes schemes: https preferred ahead of an http sidecar, then https public gateways', () => {
    BaseArweaveClient.setHost('http://127.0.0.1:1984')
    setResolvedSeedGatewayEndpoints(
      resolved({
        activePath: 'hyper-sidecar',
        arweaveHost: '127.0.0.1:1984',
        arweaveProtocol: 'http',
        arweaveBaseUrl: 'http://127.0.0.1:1984',
      }),
    )
    setPreferredArweaveReadBaseUrls([PROXY])
    expect(getArweaveReadBaseUrls()).toEqual([
      PROXY,
      'http://127.0.0.1:1984',
      ...DEFAULT_ARWEAVE_GATEWAYS.map((host) => `https://${host}`),
    ])
  })

  it('uses the public list on hybrid-fallback-http', () => {
    BaseArweaveClient.setHost('https://ar.seedprotocol.io')
    setResolvedSeedGatewayEndpoints(
      resolved({ mode: 'hybrid', activePath: 'hybrid-fallback-http', arweaveHost: 'ar.seedprotocol.io' }),
    )
    const urls = getArweaveReadBaseUrls()
    expect(urls[0]).toBe('https://ar.seedprotocol.io')
    expect(urls.length).toBeGreaterThan(1)
  })

  it('uses fallbackHosts when nothing is resolved', () => {
    BaseArweaveClient.setHost('https://arweave.net')
    setPreferredArweaveReadBaseUrls([PROXY])
    expect(getArweaveReadBaseUrls({ fallbackHosts: ['a.example', 'b.example/'] })).toEqual([
      PROXY,
      'https://a.example',
      'https://b.example',
    ])
  })
})

describe('fetchArweaveRawTextAcrossGateways', () => {
  beforeEach(() => {
    BaseArweaveClient.setHost('https://arweave.net')
    setResolvedSeedGatewayEndpoints(resolved({ activePath: 'http' }))
  })

  it('returns the preferred gateway body without touching public hosts', async () => {
    setPreferredArweaveReadBaseUrls([PROXY])
    const fetchMock = vi.fn(async (url: string | URL) => {
      if (String(url).startsWith(PROXY)) return new Response('<p>hi</p>', { status: 200 })
      throw new Error(`unexpected ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(fetchArweaveRawTextAcrossGateways(TX)).resolves.toBe('<p>hi</p>')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${PROXY}/raw/${TX}`)
  })

  it('falls back to public hosts when the preferred gateway 404s', async () => {
    setPreferredArweaveReadBaseUrls([PROXY])
    const fetchMock = vi.fn(async (url: string | URL) => {
      const s = String(url)
      if (s.startsWith(PROXY)) return new Response('nope', { status: 404 })
      if (s.startsWith('https://arweave.net/raw/')) return new Response('body', { status: 200 })
      return new Response('', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(fetchArweaveRawTextAcrossGateways(TX)).resolves.toBe('body')
  })

  it('moves on when the preferred gateway hangs past the timeout', async () => {
    setPreferredArweaveReadBaseUrls([PROXY])
    const fetchMock = vi.fn((url: string | URL, init?: RequestInit) => {
      if (String(url).startsWith(PROXY)) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
      }
      return Promise.resolve(new Response('public', { status: 200 }))
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(fetchArweaveRawTextAcrossGateways(TX, { timeoutMs: 20 })).resolves.toBe('public')
  })

  it('returns undefined when every gateway fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    await expect(fetchArweaveRawTextAcrossGateways(TX)).resolves.toBeUndefined()
  })
})

describe('readArweaveRawAcrossGateways', () => {
  const HUNG = 'https://hung.example'
  const BLOCKED = 'https://blocked.example'
  const EMPTY = 'https://empty.example'

  beforeEach(() => {
    BaseArweaveClient.setHost('https://arweave.net')
  })

  it("reports each gateway's outcome once when none serves the item", async () => {
    setPreferredArweaveReadBaseUrls([PROXY, HUNG])
    const fetchMock = vi.fn((url: string | URL, init?: RequestInit) => {
      const s = String(url)
      if (s.startsWith(HUNG)) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
      }
      if (s.startsWith(BLOCKED)) return Promise.reject(new TypeError('Failed to fetch'))
      if (s.startsWith(EMPTY)) return Promise.resolve(new Response('', { status: 200 }))
      return Promise.resolve(new Response('nope', { status: 404 }))
    })
    vi.stubGlobal('fetch', fetchMock)

    const { bytes, attempts } = await readArweaveRawAcrossGateways(TX, {
      timeoutMs: 20,
      fallbackHosts: [PROXY, 'blocked.example', 'empty.example'],
    })

    expect(bytes).toBeUndefined()
    expect(attempts).toEqual([
      { baseUrl: PROXY, outcome: 404 },
      { baseUrl: HUNG, outcome: 'timeout' },
      { baseUrl: BLOCKED, outcome: 'network' },
      { baseUrl: EMPTY, outcome: 'empty' },
      { baseUrl: 'https://arweave.net', outcome: 404 },
    ])
    const rawUrls = fetchMock.mock.calls.map(([url]) => String(url)).filter((u) => u.includes('/raw/'))
    expect(rawUrls).toHaveLength(new Set(rawUrls).size)
  })

  // Batch 17 item 9: without setHost the probe moves the host, and the host tried last was the probe's pick
  it('tries the host from before the gateway probe last, not the one the probe picked', async () => {
    BaseArweaveClient.applyProbedReadGateway('arweave.net') // no setHost: the probe may move the host
    resetArweaveReadGatewayForTests()
    const fetchMock = vi.fn(async (url: string | URL) => {
      const s = String(url)
      if (s === 'https://arweave.net/info') return new Response('', { status: 503 })
      if (s.endsWith('/info')) return new Response('{}', { status: 200 })
      if (s === `https://arweave.net/raw/${TX}`) return new Response('from arweave.net', { status: 200 })
      return new Response('', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const { bytes, attempts } = await readArweaveRawAcrossGateways(TX, { fallbackHosts: ['b.example'] })
    expect(BaseArweaveClient.getBaseUrl()).not.toBe('https://arweave.net')
    expect(new TextDecoder().decode(bytes)).toBe('from arweave.net')
    expect(attempts.at(-1)).toEqual({ baseUrl: 'https://arweave.net', outcome: 200 })
  })

  it('tries the configured host when the resolved gateways leave it out', async () => {
    BaseArweaveClient.setHost(PROXY)
    setResolvedSeedGatewayEndpoints(
      resolved({ activePath: 'http-proxy', arweaveHost: 'arweave.net', arweaveBaseUrl: 'https://arweave.net' }),
    )
    const fetchMock = vi.fn(async (url: string | URL) =>
      String(url).startsWith(PROXY) ? new Response('from proxy', { status: 200 }) : new Response('', { status: 404 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { bytes, attempts } = await readArweaveRawAcrossGateways(TX)
    expect(new TextDecoder().decode(bytes)).toBe('from proxy')
    expect(attempts.at(-1)).toEqual({ baseUrl: PROXY, outcome: 200 })
  })
})

describe('readArweaveRawAcrossGateways reading bodies', () => {
  const FIRST = 'https://first.example'
  const SECOND = 'https://second.example'

  /** `FIRST` answers with `first`, `SECOND` with "good", and nothing else has the item. */
  function serve(first: () => Response) {
    BaseArweaveClient.setHost('https://arweave.net')
    setPreferredArweaveReadBaseUrls([FIRST, SECOND])
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        const s = String(url)
        if (s.startsWith(FIRST)) return first()
        return s.startsWith(SECOND) ? new Response('good') : new Response('', { status: 404 })
      }),
    )
  }
  /** A body that sends `chunks` and then stays open. */
  function openBody(chunks: string[], onCancel = () => {}) {
    return new ReadableStream<Uint8Array>({
      start: (c) => chunks.forEach((chunk) => c.enqueue(new TextEncoder().encode(chunk))),
      cancel: onCancel,
    })
  }
  const read = async (options: Parameters<typeof readArweaveRawAcrossGateways>[1]) => {
    const { bytes, attempts } = await readArweaveRawAcrossGateways(TX, options)
    return { text: bytes && new TextDecoder().decode(bytes), attempts }
  }

  it('returns a body of exactly maxBytes', async () => {
    serve(() => new Response('1234'))
    expect(await read({ maxBytes: 4 })).toEqual({ text: '1234', attempts: [{ baseUrl: FIRST, outcome: 200 }] })
  })

  it('passes over a gateway whose Content-Length is above maxBytes', async () => {
    serve(() => new Response('12345', { headers: { 'content-length': '5' } }))
    expect(await read({ maxBytes: 4 })).toEqual({
      text: 'good',
      attempts: [{ baseUrl: FIRST, outcome: 'too-large' }, { baseUrl: SECOND, outcome: 200 }],
    })
  })

  it('stops reading a body without a length once it passes maxBytes', async () => {
    const cancelled = vi.fn()
    serve(() => new Response(openBody(['123', '456'], cancelled)))
    const { text, attempts } = await read({ maxBytes: 4 })
    expect(text).toBe('good')
    expect(attempts[0]).toEqual({ baseUrl: FIRST, outcome: 'too-large' })
    expect(cancelled).toHaveBeenCalled()
  })

  it('passes over a gateway that stalls mid-body', async () => {
    serve(() => new Response(openBody(['1'])))
    const { text, attempts } = await read({ maxBytes: 4, timeoutMs: 20 })
    expect(text).toBe('good')
    expect(attempts[0]).toEqual({ baseUrl: FIRST, outcome: 'timeout' })
  })

  it('passes over a gateway that stalls mid-body without maxBytes', async () => {
    const cancelled = vi.fn()
    serve(() => new Response(openBody(['1'], cancelled)))
    const { text, attempts } = await read({ timeoutMs: 20 })
    expect(text).toBe('good')
    expect(attempts[0]).toEqual({ baseUrl: FIRST, outcome: 'timeout' })
    expect(cancelled).toHaveBeenCalled()
  })

  it('reads a slow body that keeps arriving for longer than timeoutMs when there is no maxBytes', async () => {
    vi.useFakeTimers()
    const slow = () =>
      new ReadableStream<Uint8Array>({
        async start(c) {
          for (const chunk of ['a', 'b', 'c', 'd']) {
            await new Promise((resolve) => setTimeout(resolve, 60))
            c.enqueue(new TextEncoder().encode(chunk))
          }
          c.close()
        },
      })
    serve(() => new Response(slow()))
    const result = read({ timeoutMs: 100 })
    await vi.advanceTimersByTimeAsync(400)
    expect(await result).toEqual({ text: 'abcd', attempts: [{ baseUrl: FIRST, outcome: 200 }] })
  })

  it('passes over a body accept refuses', async () => {
    serve(() => new Response('<html>'))
    expect(await read({ accept: (bytes) => bytes[0] !== 60 })).toEqual({
      text: 'good',
      attempts: [{ baseUrl: FIRST, outcome: 'refused' }, { baseUrl: SECOND, outcome: 200 }],
    })
  })
})

describe('BaseArweaveClient.getArweaveJsApiConfig', () => {
  it('uses 443 for an https host without a port', () => {
    BaseArweaveClient.setHost('arweave.net')
    expect(BaseArweaveClient.getArweaveJsApiConfig()).toEqual({
      host: 'arweave.net',
      port: 443,
      protocol: 'https',
    })
  })

  it('splits host and port for a local sidecar', () => {
    BaseArweaveClient.setHost('http://127.0.0.1:1984')
    expect(BaseArweaveClient.getArweaveJsApiConfig()).toEqual({
      host: '127.0.0.1',
      port: 1984,
      protocol: 'http',
    })
  })

  it('drops a proxy path prefix', () => {
    BaseArweaveClient.setHost('https://app.example.com:8443/api/seed-gateway')
    expect(BaseArweaveClient.getArweaveJsApiConfig()).toEqual({
      host: 'app.example.com',
      port: 8443,
      protocol: 'https',
    })
  })

  it('handles IPv6 hosts', () => {
    BaseArweaveClient.setHost('http://[::1]:1984')
    expect(BaseArweaveClient.getArweaveJsApiConfig()).toEqual({
      host: '[::1]',
      port: 1984,
      protocol: 'http',
    })
  })

  it("keeps the page's port out of the arweave web client", () => {
    vi.stubGlobal('location', {
      protocol: 'https:',
      hostname: 'local.app.permapress.xyz',
      port: '43844',
    })
    const require = createRequire(import.meta.url)
    const ArweaveWeb = require('arweave/web/index.js').default

    BaseArweaveClient.setHost('arweave.net')
    // Without a port, arweave web init inherits location.port — the bug this guards against.
    expect(ArweaveWeb.init({ host: 'arweave.net', protocol: 'https' }).api.config.port).toBe(43844)
    expect(ArweaveWeb.init(BaseArweaveClient.getArweaveJsApiConfig()).api.config.port).toBe(443)
  })
})

describe('fetchArweaveRawBytesAcrossGateways', () => {
  beforeEach(() => {
    BaseArweaveClient.setHost('https://arweave.net')
    setResolvedSeedGatewayEndpoints(resolved({ activePath: 'http' }))
    setPreferredArweaveReadBaseUrls([PROXY])
    vi.stubGlobal('fetch', vi.fn(async () => new Response('stored', { status: 200 })))
    setArweaveContentReadTransform(async (content) => ({ ...content, bytes: new TextEncoder().encode('opened') }))
  })
  afterEach(() => setArweaveContentReadTransform(undefined))

  it('runs the read transform by default', async () => {
    const bytes = await fetchArweaveRawBytesAcrossGateways(TX)
    expect(new TextDecoder().decode(bytes)).toBe('opened')
  })

  it("returns the transaction's bytes with decode: false", async () => {
    const bytes = await fetchArweaveRawBytesAcrossGateways(TX, { decode: false })
    expect(new TextDecoder().decode(bytes)).toBe('stored')
  })
})
