import { beforeEach, expect, mock, test } from 'bun:test'
// @ts-expect-error jsdom ships no types and @types/jsdom isn't installed
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { ADMIN, BARE_KEY, CLIENT_ID, mockInAppWallet } from '../../test-utils/fakeInAppWallet'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://app.example.com' })
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  localStorage: dom.window.localStorage,
  sessionStorage: dom.window.sessionStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
})
performance.getEntriesByType = (() => [{ type: 'reload' }]) as never

const connection = { autoConnecting: true }
mock.module('thirdweb/react', () => ({
  ConnectButton: () => null,
  darkTheme: () => ({}),
  useActiveAccount: () => undefined,
  useActiveWallet: () => undefined,
  useActiveWalletConnectionStatus: () => 'disconnected',
  useIsAutoConnecting: () => connection.autoConnecting,
}))
await mockInAppWallet()

const config = {
  uploadApiBaseUrl: 'https://example.com',
  thirdwebClientId: CLIENT_ID,
  useModularExecutor: true,
}
mock.module('./PublishConfigContext', () => ({ usePublishConfig: () => config }))

const { setConfigRef } = await import('../config')
const { getModularAccountWallet } = await import('../helpers/thirdweb')
const { createRoot } = await import('react-dom/client')
const { default: ConnectButton } = await import('./ConnectButton')

beforeEach(() => setConfigRef(config))

test('the retry after a reload finds a token that is only under the default key', async () => {
  localStorage.setItem(BARE_KEY, 'jwt-1')
  const root = createRoot(dom.window.document.createElement('div'))
  await act(async () => root.render(<ConnectButton />))
  expect(getModularAccountWallet().getAccount()).toBeUndefined()

  // Thirdweb's own autoConnect ends with nothing connected.
  connection.autoConnecting = false
  await act(async () => root.render(<ConnectButton />))

  expect(getModularAccountWallet().getAccount()?.address).toBe(ADMIN)
  await act(async () => root.unmount())
})
