// Vitest setup file (Node): no network in tests. See networkGuard.ts and localEasIndexer.ts.
import { afterAll, afterEach } from 'vitest'
import { installLocalEasIndexer } from './localEasIndexer'
import { assertNoBlockedRequests } from './networkGuard'
import { installNodeNetworkGuard } from './networkGuard.node'

installNodeNetworkGuard()
installLocalEasIndexer()
afterEach(() => assertNoBlockedRequests('during this test'))
afterAll(() => assertNoBlockedRequests('in this file outside a test'))
