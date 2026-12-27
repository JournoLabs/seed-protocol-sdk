import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BaseArweaveClient } from '../src/ArweaveClient/BaseArweaveClient.js'
import { resetArweaveReadGatewayForTests } from '../src/ArweaveClient/selectReadGateway.js'
import {
  DEFAULT_ARWEAVE_GATEWAYS,
  DEFAULT_ARWEAVE_HOST,
  getArweaveReadGatewayHostsForPrimary,
  isKnownArweaveGatewayHostname,
  resolveArweaveHostFromEnv,
} from '../src/constants.js'
import { parseArweaveTransactionLink } from '../src/htmlLinks.js'

describe('resolveArweaveHostFromEnv', () => {
  const keys = ['NEXT_PUBLIC_ARWEAVE_HOST', 'ARWEAVE_HOST', 'VITE_ARWEAVE_HOST'] as const
  const original: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const key of keys) original[key] = process.env[key]
  })

  afterEach(() => {
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key]
      else process.env[key] = original[key]
    }
    resetArweaveReadGatewayForTests()
  })

  it('reads VITE_ARWEAVE_HOST', () => {
    for (const key of keys) delete process.env[key]
    process.env.VITE_ARWEAVE_HOST = 'arweave.net'
    expect(resolveArweaveHostFromEnv()).toBe('arweave.net')
  })

  it('prefers NEXT_PUBLIC_ARWEAVE_HOST over ARWEAVE_HOST and VITE_ARWEAVE_HOST', () => {
    process.env.NEXT_PUBLIC_ARWEAVE_HOST = 'one.example'
    process.env.ARWEAVE_HOST = 'two.example'
    process.env.VITE_ARWEAVE_HOST = 'three.example'
    expect(resolveArweaveHostFromEnv()).toBe('one.example')
  })

  it('strips https:// scheme', () => {
    for (const key of keys) delete process.env[key]
    process.env.ARWEAVE_HOST = 'https://arweave.net'
    expect(resolveArweaveHostFromEnv()).toBe('arweave.net')
  })
})

describe('getArweaveReadGatewayHostsForPrimary', () => {
  it('puts the default host first, once', () => {
    const hosts = getArweaveReadGatewayHostsForPrimary(DEFAULT_ARWEAVE_HOST)
    expect(hosts).toEqual([...DEFAULT_ARWEAVE_GATEWAYS])
  })

  it('keeps every default gateway after a custom primary', () => {
    const hosts = getArweaveReadGatewayHostsForPrimary('gateway.example')
    expect(hosts).toEqual(['gateway.example', ...DEFAULT_ARWEAVE_GATEWAYS])
  })

  it('keeps the port of a primary, and treats it as another gateway than the same host without one', () => {
    expect(getArweaveReadGatewayHostsForPrimary('127.0.0.1:4000')).toEqual(['127.0.0.1:4000', ...DEFAULT_ARWEAVE_GATEWAYS])
    expect(getArweaveReadGatewayHostsForPrimary(`${DEFAULT_ARWEAVE_HOST}:8443`)).toEqual([
      `${DEFAULT_ARWEAVE_HOST}:8443`,
      ...DEFAULT_ARWEAVE_GATEWAYS,
    ])
  })

  it('reads from no retired gateway, but still recognizes its links', () => {
    expect(DEFAULT_ARWEAVE_GATEWAYS).not.toContain('permagate.io')
    expect(isKnownArweaveGatewayHostname('permagate.io')).toBe(true)
    expect(parseArweaveTransactionLink(`https://permagate.io/${'a'.repeat(43)}`)?.transactionId).toBe('a'.repeat(43))
  })

  it('defaults to arweave.net, with Seed\'s gateway kept as a fallback', () => {
    expect(DEFAULT_ARWEAVE_HOST).toBe('arweave.net')
    expect(DEFAULT_ARWEAVE_GATEWAYS).toContain('ar.seedprotocol.io')
  })
})

describe('BaseArweaveClient env override', () => {
  afterEach(() => {
    resetArweaveReadGatewayForTests()
  })

  it('applies VITE_ARWEAVE_HOST in development', () => {
    process.env.NODE_ENV = 'development'
    process.env.VITE_ARWEAVE_HOST = 'arweave.net'
    resetArweaveReadGatewayForTests()
    expect(BaseArweaveClient.getHost()).toBe('arweave.net')
  })
})
