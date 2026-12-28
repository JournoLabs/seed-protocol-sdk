import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { ADMIN, BARE_KEY, CLIENT_ID, MANAGED, memoryStorage, mockInAppWallet } from '../../test-utils/fakeInAppWallet'

await mockInAppWallet()
const removedBy: string[] = []
const realSessionKeys = await import('./ensureAutomationSessionKey')
mock.module('./ensureAutomationSessionKey', () => ({
  ...realSessionKeys,
  removeAutomationSessionKey: async ({ admin }: { admin: { signer: { address: string } } }) => {
    removedBy.push(admin.signer.address)
  },
}))

const { setConfigRef } = await import('../config')
const { getConnectedAccount, getConnectedManagedAccountAddress } = await import('./thirdweb')
const { removeAutomationSessionKey } = await import('./thirdwebAutomation')

const g = globalThis as Record<string, unknown>
let testRun = 0

beforeEach(() => {
  g.window = globalThis
  g.localStorage = memoryStorage()
  g.sessionStorage = memoryStorage()
  removedBy.length = 0
  // A wallet object is kept while its settings stay the same: new ones, so none starts connected.
  testRun += 1
  setConfigRef({
    uploadApiBaseUrl: 'https://example.com',
    thirdwebClientId: CLIENT_ID,
    thirdweb: { authOptions: [`test-${testRun}`] as never },
  })
})

afterEach(() => {
  setConfigRef(null)
  delete g.window
  delete g.localStorage
  delete g.sessionStorage
})

// After a reload the session token can be under thirdweb's default key only, where the in-app
// wallets don't look.
describe('connecting an in-app wallet whose token is only under the default key', () => {
  beforeEach(() => localStorage.setItem(BARE_KEY, 'jwt-1'))

  test('getConnectedAccount returns the in-app admin account', async () => {
    expect((await getConnectedAccount())?.address).toBe(ADMIN)
  })

  test('getConnectedManagedAccountAddress returns the ManagedAccount', async () => {
    expect(await getConnectedManagedAccountAddress()).toBe(MANAGED)
  })

  test('the automation helpers default to the ManagedAccount wallet', async () => {
    await removeAutomationSessionKey({ managedAddress: MANAGED, sessionKeyAddress: ADMIN })
    expect(removedBy).toEqual([MANAGED])
  })
})

describe('getConnectedAccount', () => {
  test('returns null when there is no session', async () => {
    expect(await getConnectedAccount()).toBeNull()
  })

  test('says that EIP-7702 needs a hosted chain instead of reporting no wallet', async () => {
    setConfigRef({
      uploadApiBaseUrl: 'https://example.com',
      thirdwebClientId: CLIENT_ID,
      rpcUrl: 'http://127.0.0.1:8545',
    })
    await expect(getConnectedAccount()).rejects.toThrow("modularWalletMode to 'EOA'")
  })
})
