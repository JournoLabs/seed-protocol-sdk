import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { queryArweaveGatewayTransactionWithFallback } from '../../src/ArweaveClient/arweaveL1UploadApi.js'
import { resetArweaveReadGatewayForTests } from '../../src/ArweaveClient/selectReadGateway.js'

let server: Server
let port: number

beforeEach(async () => {
  resetArweaveReadGatewayForTests()
  server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    const body =
      req.url === '/graphql'
        ? { data: { transaction: { id: 'item-1', bundledIn: { id: 'bundle-1' }, block: { height: 7, timestamp: 8 } } } }
        : { network: 'arweave.localnet' }
    res.end(JSON.stringify(body))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterEach(async () => {
  vi.restoreAllMocks()
  resetArweaveReadGatewayForTests()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
})

describe('queryArweaveGatewayTransactionWithFallback', () => {
  it('asks the configured gateway on its port, and no other', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    const result = await queryArweaveGatewayTransactionWithFallback(`http://127.0.0.1:${port}/graphql`, 'item-1')

    expect(result).toEqual({ transactionId: 'item-1', bundledInId: 'bundle-1', blockHeight: 7, blockTimestamp: 8 })
    const hosts = new Set(fetchSpy.mock.calls.map(([url]) => new URL(String(url)).host))
    expect([...hosts]).toEqual([`127.0.0.1:${port}`])
  })
})
