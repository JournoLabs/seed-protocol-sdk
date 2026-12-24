/**
 * Unit tests for BaseArweaveClient
 * 
 * These tests use MockArweaveClient to verify the behavior of the
 * ArweaveClient without making real network requests.
 * 
 * Note: These tests run only in Node.js environment as they use MockArweaveClient.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { BaseArweaveClient, invalidateReadGatewayCache } from '@seedprotocol/arweave'
import { DEFAULT_ARWEAVE_HOST } from '@/helpers/constants'
import { MockArweaveClient } from '../../test-utils/MockArweaveClient'

// Skip in browser environment
const isNodeEnv = typeof window === 'undefined'

describe.skipIf(!isNodeEnv)('BaseArweaveClient', () => {
  let mock: MockArweaveClient
  let restore: (() => void) | undefined

  beforeEach(() => {
    mock = new MockArweaveClient()
    // configure() replaces prior impl; restore by re-configuring a fresh node client if needed
    BaseArweaveClient.configure(mock)
    MockArweaveClient.reset()
    BaseArweaveClient.setPreferredReadGateway(DEFAULT_ARWEAVE_HOST)
    BaseArweaveClient.resetReadGatewaySelectionStateForTests()
    invalidateReadGatewayCache()
  })

  afterEach(() => {
    MockArweaveClient.reset()
    restore?.()
  })

  describe('Configuration Methods', () => {
    describe('getHost()', () => {
      it('returns default gateway host', () => {
        const host = BaseArweaveClient.getHost()
        expect(host).toBe(DEFAULT_ARWEAVE_HOST)
      })

      it('returns custom host when configured via setHost()', () => {
        BaseArweaveClient.setHost('custom-gateway.example.com')
        const host = BaseArweaveClient.getHost()
        expect(host).toBe('custom-gateway.example.com')
        
        // Reset for other tests
        BaseArweaveClient.setPreferredReadGateway(DEFAULT_ARWEAVE_HOST)
      })

      it('parses http:// prefix for local gateways', () => {
        BaseArweaveClient.setHost('http://localhost:1984')
        expect(BaseArweaveClient.getHost()).toBe('localhost:1984')
        expect(BaseArweaveClient.getProtocol()).toBe('http')
        expect(BaseArweaveClient.getBaseUrl()).toBe('http://localhost:1984')
        BaseArweaveClient.setPreferredReadGateway(DEFAULT_ARWEAVE_HOST)
      })
    })

    describe('getEndpoint()', () => {
      it('returns correct GraphQL endpoint URL', () => {
        const endpoint = BaseArweaveClient.getEndpoint()
        expect(endpoint).toBe(`https://${DEFAULT_ARWEAVE_HOST}/graphql`)
      })

      it('uses configured host in endpoint URL', () => {
        BaseArweaveClient.setHost('custom-gateway.example.com')
        const endpoint = BaseArweaveClient.getEndpoint()
        expect(endpoint).toBe('https://custom-gateway.example.com/graphql')
        
        // Reset for other tests
        BaseArweaveClient.setPreferredReadGateway(DEFAULT_ARWEAVE_HOST)
      })
    })

    describe('getRawUrl()', () => {
      it('constructs correct URL for transaction ID', () => {
        const url = BaseArweaveClient.getRawUrl('abc123')
        expect(url).toBe(`https://${DEFAULT_ARWEAVE_HOST}/raw/abc123`)
      })

      it('uses configured host in URL', () => {
        BaseArweaveClient.setHost('custom-gateway.example.com')
        const url = BaseArweaveClient.getRawUrl('abc123')
        expect(url).toBe('https://custom-gateway.example.com/raw/abc123')
        
        // Reset for other tests
        BaseArweaveClient.setPreferredReadGateway(DEFAULT_ARWEAVE_HOST)
      })

      it('handles long transaction IDs', () => {
        const txId = 'bNbA3TEQVL60xlgCcqdz4ZPHFZ711cZ3hmkpGttDt_U'
        const url = BaseArweaveClient.getRawUrl(txId)
        expect(url).toBe(`https://${DEFAULT_ARWEAVE_HOST}/raw/${txId}`)
      })
    })

    describe('getStatusUrl()', () => {
      it('constructs gateway presence URL for transaction ID', () => {
        const url = BaseArweaveClient.getStatusUrl('abc123')
        expect(url).toBe(`https://${DEFAULT_ARWEAVE_HOST}/abc123`)
      })
    })
  })
})
