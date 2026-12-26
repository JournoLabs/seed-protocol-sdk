import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
// @ts-expect-error jsdom ships no types and @types/jsdom isn't installed
import { JSDOM } from 'jsdom'
import React, { act } from 'react'

const dom = new JSDOM('<!doctype html><html><body></body></html>')
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })

const ACCOUNT = '0x00000000000000000000000000000000000000aa'
const OTHER = '0x00000000000000000000000000000000000000bb'
const MANAGED = '0x00000000000000000000000000000000000000cc'

type TestWallet = { address: string | undefined; getAccount: () => { address: string } | undefined }
/** `address` is unset by a disconnect, as thirdweb's wallets do. */
const walletOf = (address: string): TestWallet => {
  const wallet: TestWallet = {
    address,
    getAccount: () => (wallet.address ? { address: wallet.address } : undefined),
  }
  return wallet
}

/** What thirdweb's hooks report. */
const connection = { wallet: undefined as TestWallet | undefined, status: 'disconnected', autoConnecting: false }
let onConnect: (wallet: TestWallet, all: TestWallet[]) => Promise<void>
mock.module('thirdweb/react', () => ({
  ConnectButton: (props: { onConnect: typeof onConnect }) => {
    onConnect = props.onConnect
    return null
  },
  darkTheme: () => ({}),
  useActiveAccount: () => connection.wallet?.getAccount(),
  useActiveWallet: () => connection.wallet,
  useActiveWalletConnectionStatus: () => connection.status,
  useIsAutoConnecting: () => connection.autoConnecting,
}))

/** Unanswered managed account lookups. */
let lookups: Array<(address: string) => void> = []
mock.module('../helpers/thirdweb', () => ({
  getClient: () => ({}),
  getConnectedManagedAccountAddress: () => new Promise<string>((resolve) => lookups.push(resolve)),
  getManagedAccountWallet: () => ({ autoConnect: async () => {} }),
  getModularAccountWallet: () => ({ autoConnect: async () => {} }),
  getSmartWalletAddressForAdmin: async () => MANAGED,
  getWalletsForConnectButton: () => [],
  deploySmartWalletContract: async () => {},
  syncPublishInAppAuthToken: () => {},
  markPublishWalletConnected: () => {},
  userChosePublishWalletDisconnect: () => false,
}))
mock.module('../helpers/thirdwebChain', () => ({ getPublishThirdwebChain: () => ({ id: 1 }) }))
mock.module('../helpers/adapters/thirdwebAccount', () => ({
  fromThirdwebAccount: ({ address }: { address: string }, { kind }: { kind: string }) => ({
    kind,
    signer: { address },
    txSender: { address },
  }),
}))
const config = { useModularExecutor: true }
mock.module('./PublishConfigContext', () => ({ usePublishConfig: () => config }))
mock.module('./endPublishSession', () => ({ endPublishSession: async () => {} }))

const registered: string[] = []
const realRegistry = await import('../helpers/publishWalletRegistry')
mock.module('../helpers/publishWalletRegistry', () => ({
  ...realRegistry,
  setPublishWallet: async (wallet: { signer: { address: string }; publisherAddress: string }) => {
    registered.push(`${wallet.signer.address} as ${wallet.publisherAddress}`)
  },
  waitUntilSeedInitialized: async () => {},
}))
mock.module('../services/publishManager', () => ({ PublishManager: { stopAll: () => {} } }))

const { createRoot } = await import('react-dom/client')
const { default: ConnectButton } = await import('./ConnectButton')

let root: ReturnType<typeof createRoot>
/** Renders with what `connection` holds now. */
const render = async () => {
  await act(async () => root.render(<ConnectButton />))
}
const answerLookups = () =>
  act(async () => {
    for (const resolve of lookups.splice(0)) resolve(MANAGED)
  })
const connect = async (wallet: TestWallet) => {
  Object.assign(connection, { wallet, status: 'connected' })
  await render()
}
const disconnect = async () => {
  if (connection.wallet) connection.wallet.address = undefined
  Object.assign(connection, { wallet: undefined, status: 'disconnected' })
  await render()
}

beforeEach(async () => {
  Object.assign(connection, { wallet: undefined, status: 'disconnected', autoConnecting: false })
  lookups = []
  registered.length = 0
  root = createRoot(dom.window.document.createElement('div'))
  await render()
})
afterEach(async () => {
  await act(async () => root.unmount())
})

describe('ConnectButton registering the wallet', () => {
  test('a connected wallet is registered once, also when onConnect reports it too', async () => {
    const wallet = walletOf(ACCOUNT)
    const reported = onConnect(wallet, [wallet])
    await connect(wallet)
    await answerLookups()
    await act(() => reported)
    expect(registered).toEqual([`${ACCOUNT} as ${MANAGED}`])
  })

  test('a disconnect during the account lookup leaves the wallet unregistered', async () => {
    const wallet = walletOf(ACCOUNT)
    const reported = onConnect(wallet, [wallet])
    await connect(wallet)
    await disconnect()
    await answerLookups()
    await act(() => reported)
    expect(registered).toEqual([])
  })

  test('a wallet that replaces another during its lookup is the only one registered', async () => {
    await connect(walletOf(ACCOUNT))
    const [first] = lookups.splice(0)
    expect(first).toBeDefined()
    await connect(walletOf(OTHER))
    await answerLookups()
    await act(async () => first?.(MANAGED))
    expect(registered).toEqual([`${OTHER} as ${MANAGED}`])
  })

  test('reconnecting after a disconnect during the lookup registers the wallet', async () => {
    await connect(walletOf(ACCOUNT))
    await disconnect()
    await connect(walletOf(ACCOUNT))
    await answerLookups()
    expect(registered).toEqual([`${ACCOUNT} as ${MANAGED}`])
  })

  test('unmounting during the lookup still registers a wallet that stays connected', async () => {
    await connect(walletOf(ACCOUNT))
    await act(async () => root.unmount())
    await answerLookups()
    expect(registered).toEqual([`${ACCOUNT} as ${MANAGED}`])
    root = createRoot(dom.window.document.createElement('div'))
  })
})
