import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ARWEAVE_GRAPHQL_TIMEOUT_MS, DefaultArweaveClient } from '../../src/index.js'
import { NodeArweaveClient } from '../../src/node/ArweaveClient.js'
import { setPreferredArweaveReadBaseUrls } from '../../src/gateway/gatewayState.js'
import { DEFAULT_ARWEAVE_RAW_READ_TIMEOUT_MS } from '../../src/gateway/readBaseUrls.js'
import { BaseArweaveClient } from '../../src/ArweaveClient/BaseArweaveClient.js'

const TX = 'a'.repeat(43)

// The preferred-gateway loop used to live only in the SDK's browser client, so Node reads went
// straight to the configured host and missed data items not yet on L1.
describe('DefaultArweaveClient.getTransactionData', () => {
  afterEach(() => {
    setPreferredArweaveReadBaseUrls([])
    BaseArweaveClient.setHost('arweave.net')
    vi.unstubAllGlobals()
  })

  it.each([
    ['DefaultArweaveClient', DefaultArweaveClient],
    ['NodeArweaveClient', NodeArweaveClient],
  ])('%s reads from a preferred gateway first', async (_name, Client) => {
    setPreferredArweaveReadBaseUrls(['https://sidecar.example.com/gw'])
    const fetchMock = vi.fn(async (url: string) =>
      url.startsWith('https://sidecar.example.com/gw/raw/')
        ? new Response('from-sidecar', { status: 200 })
        : new Response('wrong', { status: 500 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const data = await new Client().getTransactionData(TX, { string: true })
    expect(data).toBe('from-sidecar')
    expect(String(fetchMock.mock.calls[0][0])).toBe(`https://sidecar.example.com/gw/raw/${TX}`)
  })

  it('falls through to the configured gateway when the preferred one misses', async () => {
    setPreferredArweaveReadBaseUrls(['https://sidecar.example.com'])
    BaseArweaveClient.setHost('app.example.com/api/seed-gateway')
    const fetchMock = vi.fn(async (url: string) =>
      url.startsWith('https://sidecar.example.com/')
        ? new Response('', { status: 404 })
        : new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const data = await new DefaultArweaveClient().getTransactionData(TX)
    expect(Array.from(data as Uint8Array)).toEqual([1, 2, 3])
    expect(String(fetchMock.mock.calls.at(-1)?.[0])).toContain(`/api/seed-gateway/raw/${TX}`)
  })

  it('skips preferred gateways when undecoded data is asked for', async () => {
    setPreferredArweaveReadBaseUrls(['https://sidecar.example.com'])
    BaseArweaveClient.setHost('app.example.com/api/seed-gateway')
    const fetchMock = vi.fn(async () => new Response('raw', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await new DefaultArweaveClient().getTransactionData(TX, { decode: false, string: true })
    expect(fetchMock.mock.calls.every(([url]) => !String(url).includes('sidecar'))).toBe(true)
  })
})

describe('DefaultArweaveClient when a gateway stalls mid-body', () => {
  /** A 2xx whose body sends one byte and then stays open. */
  const stalled = () =>
    new Response(new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new Uint8Array([1])) }))

  beforeEach(() => {
    vi.useFakeTimers()
    BaseArweaveClient.setHost('app.example.com/api/seed-gateway')
  })
  afterEach(() => {
    vi.useRealTimers()
    setPreferredArweaveReadBaseUrls([])
    BaseArweaveClient.setHost('arweave.net')
    vi.unstubAllGlobals()
  })

  it.each([true, false])('getTransactionData moves on from a preferred gateway (string: %s)', async (string) => {
    setPreferredArweaveReadBaseUrls(['https://sidecar.example.com'])
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (url.startsWith('https://sidecar.example.com/') ? stalled() : new Response('ok'))),
    )
    const pending = new DefaultArweaveClient().getTransactionData(TX, { string })
    await vi.advanceTimersByTimeAsync(DEFAULT_ARWEAVE_RAW_READ_TIMEOUT_MS)
    const data = await pending
    expect(typeof data === 'string' ? data : new TextDecoder().decode(data)).toBe('ok')
  })

  it('getTransactionData rejects when the configured gateway stalls', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => stalled()))
    const settled = expect(new DefaultArweaveClient().getTransactionData(TX)).rejects.toThrow(/stalled/)
    await vi.advanceTimersByTimeAsync(DEFAULT_ARWEAVE_RAW_READ_TIMEOUT_MS)
    await settled
  })

  it('downloadFiles reports the stalled transaction and downloads the rest', async () => {
    const other = 'b'.repeat(43)
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith(TX) ? stalled() : new Response('ok'))))
    const pending = new DefaultArweaveClient().downloadFiles({ transactionIds: [TX, other] })
    await vi.advanceTimersByTimeAsync(DEFAULT_ARWEAVE_RAW_READ_TIMEOUT_MS)
    expect(await pending).toMatchObject([
      { transactionId: TX, success: false, error: expect.stringMatching(/stalled/) },
      { transactionId: other, success: true },
    ])
  })
})

describe('DefaultArweaveClient when a gateway never answers', () => {
  /** Settles only when its request is aborted. */
  const silent = (init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
    })

  beforeEach(() => {
    vi.useFakeTimers()
    BaseArweaveClient.setHost('app.example.com/api/seed-gateway')
  })
  afterEach(() => {
    vi.useRealTimers()
    BaseArweaveClient.setHost('arweave.net')
    vi.unstubAllGlobals()
  })

  it('getTransactionData rejects when the configured proxy is silent', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => silent(init)))
    const settled = expect(new DefaultArweaveClient().getTransactionData(TX)).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(DEFAULT_ARWEAVE_RAW_READ_TIMEOUT_MS)
    await settled
  })

  it('downloadFiles reports the silent transaction and downloads the rest', async () => {
    const other = 'b'.repeat(43)
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => (url.endsWith(TX) ? silent(init) : Promise.resolve(new Response('ok')))),
    )
    const pending = new DefaultArweaveClient().downloadFiles({ transactionIds: [TX, other] })
    await vi.advanceTimersByTimeAsync(DEFAULT_ARWEAVE_RAW_READ_TIMEOUT_MS)
    expect(await pending).toMatchObject([
      { transactionId: TX, success: false, error: expect.stringMatching(/timed out/) },
      { transactionId: other, success: true },
    ])
  })
})

describe('DefaultArweaveClient GraphQL requests', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('abort after ARWEAVE_GRAPHQL_TIMEOUT_MS when the gateway never answers', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
          }),
      ),
    )
    const pending = new DefaultArweaveClient().getArweaveClient().request('{ transactions { edges { node { id } } } }')
    const settled = expect(pending).rejects.toThrow(/timed out after 30000 ms/)
    await vi.advanceTimersByTimeAsync(ARWEAVE_GRAPHQL_TIMEOUT_MS)
    await settled
  })
})
