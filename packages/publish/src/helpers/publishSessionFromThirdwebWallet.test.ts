import { beforeEach, describe, expect, mock, test } from 'bun:test'
import type { Wallet } from 'thirdweb/wallets'
import type { PublishConfig } from '../config'

const ACCOUNT = '0x00000000000000000000000000000000000000Aa'
const ADMIN = '0x00000000000000000000000000000000000000Ad'
const MANAGED = '0x00000000000000000000000000000000000000Cc'

const state = {
  managed: async (): Promise<string> => MANAGED,
  derived: async (_admin: string): Promise<string> => MANAGED,
  lookups: 0,
  deployed: [] as string[],
}
const realThirdweb = await import('./thirdweb')
mock.module('./thirdweb', () => ({
  ...realThirdweb,
  getConnectedManagedAccountAddress: () => {
    state.lookups += 1
    return state.managed()
  },
  getSmartWalletAddressForAdmin: (admin: string) => state.derived(admin),
  deploySmartWalletContract: async ({ address }: { address: string }) => {
    state.deployed.push(address)
  },
}))

const { publishSessionFromThirdwebWallet } = await import('./publishSessionFromThirdwebWallet')

const walletOf = (address?: string, admin?: string) =>
  ({
    getAccount: () => address && { address },
    ...(admin && { getAdminAccount: () => ({ address: admin }) }),
  }) as unknown as Wallet
const config = { uploadApiBaseUrl: 'https://example.com' } as PublishConfig
const modular = { ...config, useModularExecutor: true }
const fail = async (): Promise<never> => {
  throw new Error('unavailable')
}

beforeEach(() => {
  Object.assign(state, { managed: async () => MANAGED, derived: async () => MANAGED, lookups: 0, deployed: [] })
})

describe('publishSessionFromThirdwebWallet', () => {
  test('a wallet with no connected account has no session', async () => {
    expect(await publishSessionFromThirdwebWallet(walletOf(), modular)).toBeNull()
  })

  // An injected wallet, or an in-app one that reports itself as its admin.
  test.each([undefined, ACCOUNT.toLowerCase()])('a plain key publishes as itself (admin: %p)', async (admin) => {
    const session = await publishSessionFromThirdwebWallet(walletOf(ACCOUNT, admin), config)
    expect(session).toMatchObject({
      kind: 'eoa',
      publisherAddress: ACCOUNT,
      ownedAddresses: [ACCOUNT.toLowerCase()],
    })
    expect(session?.signer.address).toBe(ACCOUNT)
    for (const key of ['dataItemSigner', 'deploy', 'adminAddress']) expect(session).not.toHaveProperty(key)
    expect(state.lookups).toBe(0)
  })

  test('a smart wallet signs data items with its admin and can be deployed', async () => {
    const session = await publishSessionFromThirdwebWallet(walletOf(ACCOUNT, ADMIN), config)
    expect(session).toMatchObject({
      kind: 'smart',
      publisherAddress: ACCOUNT,
      ownedAddresses: [ACCOUNT.toLowerCase()],
      adminAddress: ADMIN,
    })
    expect(session?.txSender.address).toBe(ACCOUNT)
    expect(session?.dataItemSigner?.address).toBe(ADMIN)
    await session?.deploy?.()
    expect(state.deployed).toEqual([ACCOUNT])
  })

  describe('with the modular executor', () => {
    test('an in-app EOA publishes as its ManagedAccount and signs data items itself', async () => {
      const session = await publishSessionFromThirdwebWallet(walletOf(ACCOUNT), modular)
      expect(session).toMatchObject({
        kind: 'modular',
        publisherAddress: MANAGED,
        ownedAddresses: [ACCOUNT.toLowerCase(), MANAGED.toLowerCase()],
      })
      expect(session?.dataItemSigner?.address).toBe(ACCOUNT)
      expect(session).not.toHaveProperty('deploy')
    })

    test("the factory's address is used while the managed wallet can't connect", async () => {
      const asked: string[] = []
      state.managed = fail
      state.derived = async (admin) => {
        asked.push(admin)
        return MANAGED
      }
      const session = await publishSessionFromThirdwebWallet(walletOf(ACCOUNT, ADMIN), modular)
      expect(session).toMatchObject({ kind: 'modular', publisherAddress: MANAGED, adminAddress: ADMIN })
      expect(asked).toEqual([ADMIN])
    })

    test('a lookup that fails once is tried again', async () => {
      state.derived = fail
      state.managed = async () => (state.lookups === 1 ? fail() : MANAGED)
      expect((await publishSessionFromThirdwebWallet(walletOf(ACCOUNT), modular))?.publisherAddress).toBe(MANAGED)
    })

    test('with no ManagedAccount to find, the EOA publishes as itself', async () => {
      state.managed = fail
      state.derived = fail
      const session = await publishSessionFromThirdwebWallet(walletOf(ACCOUNT), modular)
      expect(session).toMatchObject({ kind: 'eoa', publisherAddress: ACCOUNT })
    })
  })
})
