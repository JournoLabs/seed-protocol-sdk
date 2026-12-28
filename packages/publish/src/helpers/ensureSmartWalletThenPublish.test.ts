import { afterEach, describe, expect, mock, test } from 'bun:test'
import { isPublishWallet } from './seedSigner'

const cfg = { useModularExecutor: true as boolean }
const getConnectedManagedAccountAddressMock = mock(() =>
  Promise.resolve('0xmanaged0000000000000000000000000000000001'),
)
const getConnectedAccountMock = mock(() =>
  Promise.resolve({ address: '0xmodular0000000000000000000000000000000002' } as import('thirdweb/wallets').Account),
)
// createPublish resolves the spawned publish actor.
const createPublishMock = mock(async () => ({ id: 'publish-actor' }))
const resolveSmartWalletForPublishMock = mock(() => Promise.resolve({ needsDeploy: true as const }))
const ensureEip7702ModularAccountReadyMock = mock(() => Promise.resolve())

mock.module('../config', () => ({
  getConfigRef: () => null,
  getPublishConfig: () => cfg,
}))

mock.module('./ensureEip7702ModularAccountReady', () => ({
  ensureEip7702ModularAccountReady: (...args: unknown[]) => ensureEip7702ModularAccountReadyMock(...args),
}))

mock.module('./thirdweb', () => ({
  getConnectedAccount: (...args: unknown[]) => getConnectedAccountMock(...args),
  getConnectedManagedAccountAddress: (...args: unknown[]) => getConnectedManagedAccountAddressMock(...args),
  resolveSmartWalletForPublish: (...args: unknown[]) => resolveSmartWalletForPublishMock(...args),
}))

mock.module('./adapters/thirdwebAccount', () => ({
  fromThirdwebAccount: (account: { address: string }, options?: { kind?: string }) => {
    const SEED_SIGNER_BRAND = Symbol.for('seedprotocol.SeedSigner')
    const SEED_TX_SENDER_BRAND = Symbol.for('seedprotocol.SeedTxSender')
    const address = account.address as `0x${string}`
    const signer = Object.assign(
      { address, signMessage: async () => '0x' as `0x${string}` },
      { [SEED_SIGNER_BRAND]: true as const },
    )
    const txSender = Object.assign(
      {
        address,
        sendTransaction: async () => ({ transactionHash: '0x' as `0x${string}` }),
      },
      { [SEED_TX_SENDER_BRAND]: true as const },
    )
    return { signer, txSender, ...(options?.kind && { kind: options.kind }) }
  },
}))

mock.module('thirdweb/utils', () => ({
  isContractDeployed: mock(async () => true),
}))

mock.module('../services/publishManager', () => ({
  PublishManager: {
    createPublish: (...args: unknown[]) => createPublishMock(...args),
    publishBlocker: async () => 'none',
  },
}))

afterEach(() => {
  cfg.useModularExecutor = true
  getConnectedManagedAccountAddressMock.mockClear()
  getConnectedAccountMock.mockClear()
  createPublishMock.mockClear()
  resolveSmartWalletForPublishMock.mockClear()
  ensureEip7702ModularAccountReadyMock.mockClear()
  getConnectedManagedAccountAddressMock.mockImplementation(() =>
    Promise.resolve('0xmanaged0000000000000000000000000000000001'),
  )
  getConnectedAccountMock.mockImplementation(() =>
    Promise.resolve({ address: '0xmodular0000000000000000000000000000000002' } as import('thirdweb/wallets').Account),
  )
  ensureEip7702ModularAccountReadyMock.mockImplementation(() => Promise.resolve())
})

const itemStub = {
  seedLocalId: 'seed-1',
  modelName: 'TestModel',
  schemaUid: '0x0000000000000000000000000000000000000000000000000000000000000001',
} as import('@seedprotocol/sdk').Item<any>

describe('ensureSmartWalletThenPublish (useModularExecutor)', () => {
  test('returns managed_not_ready when modular account is not connected', async () => {
    getConnectedAccountMock.mockImplementationOnce(() => Promise.resolve(null))
    const { ensureSmartWalletThenPublish } = await import('./ensureSmartWalletThenPublish')
    const result = await ensureSmartWalletThenPublish(itemStub, null, async () => '0xany')
    expect(result).toEqual({
      outcome: 'managed_not_ready',
      error: expect.objectContaining({
        code: 'MANAGED_ACCOUNT_UNAVAILABLE',
      }),
    })
    expect(createPublishMock).not.toHaveBeenCalled()
  })

  test('a config that cannot connect the in-app wallet is reported with its own message', async () => {
    const cause = new Error("Set PublishConfig.thirdweb.modularWalletMode to 'EOA'")
    getConnectedAccountMock.mockImplementationOnce(() => Promise.reject(cause))
    const { ensureSmartWalletThenPublish } = await import('./ensureSmartWalletThenPublish')
    const result = await ensureSmartWalletThenPublish(itemStub, null, async () => '0xany')
    if (result.outcome !== 'managed_not_ready') throw new Error(`unexpected outcome ${result.outcome}`)
    expect(result.error.code).toBe('MANAGED_ACCOUNT_UNAVAILABLE')
    expect(result.error.message).toBe(`The publish config cannot connect the in-app wallet. (${cause.message})`)
    expect(result.error.underlyingCause).toBe(cause)
    expect(createPublishMock).not.toHaveBeenCalled()
  })

  test('calls createPublish with managed address and PublishWallet without blocking on prep', async () => {
    const { ensureSmartWalletThenPublish } = await import('./ensureSmartWalletThenPublish')
    const modular = { address: '0xmodular0000000000000000000000000000000002' } as import('thirdweb/wallets').Account
    getConnectedAccountMock.mockImplementationOnce(() => Promise.resolve(modular))

    const result = await ensureSmartWalletThenPublish(itemStub, null, async () => '0xany')

    expect(result.outcome).toBe('started')
    expect(createPublishMock).toHaveBeenCalledTimes(1)
    const [it, address, account, opts] = createPublishMock.mock.calls[0] as [
      typeof itemStub,
      string,
      import('./seedSigner').PublishWallet,
      { dataItemSigner?: import('./seedSigner').SeedSigner },
    ]
    expect(it).toBe(itemStub)
    expect(address).toBe('0xmanaged0000000000000000000000000000000001')
    expect(isPublishWallet(account)).toBe(true)
    expect(account.signer.address.toLowerCase()).toBe(modular.address.toLowerCase())
    // The in-app EOA publishes as the ManagedAccount; createPublish picks its data item signer
    // (the session's, else this EOA's), so none is fixed here.
    expect(account.kind).toBe('modular')
    expect(opts?.dataItemSigner).toBeUndefined()
    expect(ensureEip7702ModularAccountReadyMock).not.toHaveBeenCalled()
  })

  test('spawns publish immediately; EIP-7702 readiness is owned by the publish actor', async () => {
    ensureEip7702ModularAccountReadyMock.mockImplementationOnce(() =>
      Promise.reject(new Error('readiness failed')),
    )
    const { ensureSmartWalletThenPublish } = await import('./ensureSmartWalletThenPublish')

    const result = await ensureSmartWalletThenPublish(itemStub, null, async () => '0xany')

    expect(result.outcome).toBe('started')
    expect(createPublishMock).toHaveBeenCalledTimes(1)
    expect(ensureEip7702ModularAccountReadyMock).not.toHaveBeenCalled()
  })

  test('returns managed_not_ready when managed account address is unavailable', async () => {
    getConnectedManagedAccountAddressMock.mockImplementationOnce(() =>
      Promise.reject(new Error('managed wallet unavailable')),
    )
    const { ensureSmartWalletThenPublish } = await import('./ensureSmartWalletThenPublish')
    const result = await ensureSmartWalletThenPublish(itemStub, null, async () => '0xany')
    expect(result).toEqual({
      outcome: 'managed_not_ready',
      error: expect.objectContaining({
        code: 'MANAGED_ACCOUNT_UNAVAILABLE',
      }),
    })
    expect(createPublishMock).not.toHaveBeenCalled()
  })
})

describe('ensureSmartWalletThenPublish (non-modular)', () => {
  test('uses resolveSmartWalletForPublish and publisher address', async () => {
    cfg.useModularExecutor = false
    const resolvedAccount = { address: '0xeoa000000000000000000000000000000000003' } as import('thirdweb/wallets').Account
    resolveSmartWalletForPublishMock.mockImplementationOnce(() =>
      Promise.resolve({
        address: '0xpublisher00000000000000000000000000000004',
        account: resolvedAccount,
      }),
    )

    const { ensureSmartWalletThenPublish } = await import('./ensureSmartWalletThenPublish')
    const result = await ensureSmartWalletThenPublish(itemStub, resolvedAccount, async () => '0xany')

    expect(result.outcome).toBe('started')
    expect(createPublishMock).toHaveBeenCalledTimes(1)
    const [, address, account] = createPublishMock.mock.calls[0] as [
      unknown,
      string,
      import('./seedSigner').PublishWallet,
    ]
    expect(address).toBe('0xpublisher00000000000000000000000000000004')
    expect(isPublishWallet(account)).toBe(true)
    expect(account.signer.address.toLowerCase()).toBe(resolvedAccount.address.toLowerCase())
    cfg.useModularExecutor = true
  })

  // createPublish takes options.dataItemSigner as the caller's choice, ahead of config.dataItemSigner.
  // Its own order is covered by createPublish.signer.node.test.ts.
  describe('data item signer', () => {
    const admin = { address: '0xeoa000000000000000000000000000000000003' } as import('thirdweb/wallets').Account
    const publish = async (account: typeof admin, options?: object) => {
      cfg.useModularExecutor = false
      resolveSmartWalletForPublishMock.mockImplementationOnce(
        () => Promise.resolve({ address: '0xpublisher00000000000000000000000000000004', account }) as never,
      )
      const { ensureSmartWalletThenPublish } = await import('./ensureSmartWalletThenPublish')
      await ensureSmartWalletThenPublish(itemStub, account, async () => '0xany', options as never)
      const [, , wallet, opts] = createPublishMock.mock.calls[0] as unknown as [
        unknown,
        string,
        { dataItemSigner?: { address: string } },
        { dataItemSigner?: unknown },
      ]
      return { wallet, opts }
    }

    test("the admin EOA is the wallet's signer, not the caller's choice", async () => {
      const { wallet, opts } = await publish(admin)
      expect(opts.dataItemSigner).toBeUndefined()
      expect(wallet.dataItemSigner?.address).toBe(admin.address)
    })

    test("a registered session's signer isn't passed as the caller's choice", async () => {
      const { fromThirdwebAccount } = await import('./adapters/thirdwebAccount')
      const { setPublishWallet } = await import('./publishWalletRegistry')
      const session = fromThirdwebAccount(admin, { kind: 'eoa' })
      void setPublishWallet({ ...session, dataItemSigner: session.signer })
      try {
        expect((await publish(admin)).opts.dataItemSigner).toBeUndefined()
      } finally {
        void setPublishWallet(null)
      }
    })

    test("the caller's signer is passed on, and a smart account is never its own data item signer", async () => {
      const { fromThirdwebAccount } = await import('./adapters/thirdwebAccount')
      const { signer } = fromThirdwebAccount(admin, { kind: 'eoa' })
      const smart = { address: '0xpublisher00000000000000000000000000000004' } as typeof admin
      const { wallet, opts } = await publish(smart, { dataItemSigner: signer })
      expect(opts.dataItemSigner).toBe(signer)
      expect(wallet.dataItemSigner).toBeUndefined()
    })
  })
})
