import { afterEach, describe, expect, it } from 'vitest'
import { BaseArweaveClient } from '../../src/ArweaveClient/BaseArweaveClient.js'
import { setResolvedSeedGatewayEndpoints } from '../../src/gateway/gatewayState.js'
import { getPublicArweaveBaseUrl, getPublicArweaveRawUrl } from '../../src/gateway/publicUrl.js'
import { resolveSeedGatewayEndpoints } from '../../src/gateway/resolveSeedGatewayEndpoints.js'

const TX = 'a'.repeat(43)

describe('getPublicArweaveBaseUrl', () => {
  const originalBaseUrl = BaseArweaveClient.getBaseUrl()
  afterEach(() => {
    setResolvedSeedGatewayEndpoints(null)
    BaseArweaveClient.setHost(originalBaseUrl)
  })

  it('never writes the read host before endpoints resolve, even when it is a local sidecar', () => {
    BaseArweaveClient.setHost('http://127.0.0.1:1984')
    expect(getPublicArweaveRawUrl(TX)).toBe(`https://arweave.net/raw/${TX}`)
  })

  it('uses a public read host set before endpoints resolve (a query or feed server)', () => {
    BaseArweaveClient.setHost('gateway.example')
    expect(getPublicArweaveBaseUrl()).toBe('https://gateway.example')
  })

  it('never writes an app proxy read host before endpoints resolve', () => {
    BaseArweaveClient.setHost('app.example.com/api/seed-gateway')
    expect(getPublicArweaveRawUrl(TX)).toBe(`https://arweave.net/raw/${TX}`)
  })

  it('treats an empty arweaveDomain as the default host', async () => {
    setResolvedSeedGatewayEndpoints(await resolveSeedGatewayEndpoints({ transport: 'http-gateway', arweaveDomain: '' }))
    expect(getPublicArweaveRawUrl(TX)).toBe(`https://arweave.net/raw/${TX}`)
  })
})

describe('getPublicArweaveRawUrl with a scheme id', () => {
  it('reads an ar:// id as the transaction id', () => {
    expect(getPublicArweaveRawUrl(`ar://${TX}`)).toBe(`https://arweave.net/raw/${TX}`)
  })

  it('builds no Arweave URL for ar://<tx> with a path, query or fragment', () => {
    expect(getPublicArweaveRawUrl(`ar://${TX}/index.html`)).toBeUndefined()
    expect(getPublicArweaveRawUrl(`ar://${TX}?x=1`)).toBeUndefined()
  })

  it('builds no Arweave URL for an ipfs:// or other scheme id', () => {
    expect(getPublicArweaveRawUrl('ipfs://bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy')).toBeUndefined()
    expect(getPublicArweaveRawUrl('foo://bar')).toBeUndefined()
  })
})
