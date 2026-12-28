import { beforeEach, describe, expect, mock, test } from 'bun:test'
import type { Account } from 'thirdweb/wallets'

const ADMIN = '0x00000000000000000000000000000000000000Ad'
const MANAGED = '0x00000000000000000000000000000000000000Cc'
const STRANGER = '0x00000000000000000000000000000000000000Ee'

const state = { deployed: true, connect: async () => ({ address: MANAGED }) as { address: string } | null }
mock.module('~/helpers/thirdweb', () => ({
  getSmartWalletAddressForAdmin: async () => MANAGED,
  isSmartWalletDeployed: async () => state.deployed,
  connectInApp: () => state.connect(),
}))

const { resolveRevokeAccount } = await import('./resolveRevokeAccount')

const account = { address: ADMIN } as Account
const revokerOf = async (attester: string | null) => (await resolveRevokeAccount({ account, attester })).address

beforeEach(() => {
  state.deployed = true
  state.connect = async () => ({ address: MANAGED })
})

describe('resolveRevokeAccount', () => {
  test('the ManagedAccount revokes what it attested, in any letter case', async () => {
    expect(await revokerOf(MANAGED.toLowerCase())).toBe(MANAGED)
  })

  test.each([null, ADMIN.toLowerCase(), STRANGER])('attester %p: the connected account stays', async (attester) => {
    expect(await revokerOf(attester)).toBe(ADMIN)
  })

  test('the connected account stays when the ManagedAccount is not deployed or not connectable', async () => {
    state.deployed = false
    expect(await revokerOf(MANAGED)).toBe(ADMIN)
    state.deployed = true
    state.connect = async () => null
    expect(await revokerOf(MANAGED)).toBe(ADMIN)
    state.connect = async () => {
      throw new Error('No session')
    }
    expect(await revokerOf(MANAGED)).toBe(ADMIN)
  })
})
