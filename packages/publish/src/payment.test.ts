import { describe, expect, test } from 'bun:test'
import { resolveThirdwebWalletOptions } from './config'
import {
  assertPublishPaymentConfig,
  PublishPaymentConfigError,
  resolvePublishPayment,
  resolvePublishSender,
} from './payment'

describe('resolvePublishSender', () => {
  test('modular executor wins', () => {
    expect(resolvePublishSender({ useModularExecutor: true, bundlerUrl: 'https://b' })).toBe('modular')
  })
  test('bundlerUrl selects the EIP-7702 sender', () => {
    expect(resolvePublishSender({ bundlerUrl: 'https://b' })).toBe('eip7702')
  })
  test("accountMode 'eoa' keeps the wallet even with a bundler", () => {
    expect(resolvePublishSender({ bundlerUrl: 'https://b', accountMode: 'eoa' })).toBe('wallet')
  })
  test('eip7702 without a bundler falls back to the wallet', () => {
    expect(resolvePublishSender({ accountMode: 'eip7702' })).toBe('wallet')
  })
})

describe('resolvePublishPayment', () => {
  test('modular: Thirdweb sponsors by default', () => {
    expect(resolvePublishPayment({ useModularExecutor: true }).gas).toEqual({ payer: 'sponsored', sponsor: 'thirdweb' })
  })
  // Batch 16 item 11 (D58): a wallet that sends as the ManagedAccount says who pays its gas
  test('modular: a wallet sending as the ManagedAccount reports its own payer, not Thirdweb', () => {
    const MANAGED = '0x' + '6'.repeat(40)
    const sendsAsManaged = (gas: unknown) => ({
      signer: { address: '0x' + '1'.repeat(40) },
      txSender: { address: MANAGED, gas },
      publisherAddress: MANAGED,
    })
    const config = { useModularExecutor: true }
    expect(resolvePublishPayment(config, sendsAsManaged({ payer: 'user' }) as never).gas).toEqual({ payer: 'user' })
    expect(resolvePublishPayment(config, sendsAsManaged({ payer: 'sponsored', sponsor: 'paymaster' }) as never).gas).toEqual({
      payer: 'sponsored',
      sponsor: 'paymaster',
    })
    // ConnectButton's in-app wallet doesn't send as the ManagedAccount: Thirdweb sponsors
    const inApp = { signer: { address: '0x' + '8'.repeat(40) }, txSender: { address: '0x' + '8'.repeat(40) } }
    expect(resolvePublishPayment(config, inApp as never).gas).toEqual({ payer: 'sponsored', sponsor: 'thirdweb' })
  })

  test('modular: sponsorGas false means the user pays', () => {
    expect(resolvePublishPayment({ useModularExecutor: true, thirdweb: { sponsorGas: false } }).gas.payer).toBe('user')
  })
  test("modular: payment.gas 'user' is the sponsorGas default", () => {
    const config = { useModularExecutor: true, payment: { gas: 'user' as const } }
    expect(resolvePublishPayment(config).gas.payer).toBe('user')
    expect(resolveThirdwebWalletOptions(config).sponsorGas).toBe(false)
  })
  test('eip7702: a paymaster sponsors, with or without paymasterUrl', () => {
    expect(resolvePublishPayment({ bundlerUrl: 'https://b' }).gas).toEqual({ payer: 'sponsored', sponsor: 'paymaster' })
    expect(resolvePublishPayment({ bundlerUrl: 'https://b', paymasterUrl: 'https://p' }).gas.payer).toBe('sponsored')
  })
  test("eip7702: payment.gas 'user' sends unsponsored", () => {
    expect(resolvePublishPayment({ bundlerUrl: 'https://b', payment: { gas: 'user' } }).gas.payer).toBe('user')
  })
  test('reports a user fallback for a sponsored eip7702 sender', () => {
    const config = { bundlerUrl: 'https://b', paymasterUrl: 'https://p', payment: { whenSponsorDeclines: 'user' as const } }
    expect(resolvePublishPayment(config).gas).toEqual({ payer: 'sponsored', sponsor: 'paymaster', fallback: 'user' })
  })
  test('no fallback by default', () => {
    const gas = resolvePublishPayment({ bundlerUrl: 'https://b', paymasterUrl: 'https://p', payment: {} }).gas
    expect('fallback' in gas).toBe(false)
    const failing = resolvePublishPayment({ bundlerUrl: 'https://b', paymasterUrl: 'https://p', payment: { whenSponsorDeclines: 'fail' } }).gas
    expect('fallback' in failing).toBe(false)
  })
  test('wallet: the user pays', () => {
    expect(resolvePublishPayment({}).gas.payer).toBe('user')
  })
  test('storage: operator by default, data items through the upload API', () => {
    const operator = { payer: 'operator', path: 'bundler', uploadTo: 'upload-api' } as const
    expect(resolvePublishPayment({}).storage).toEqual(operator)
    expect(resolvePublishPayment({ useArweaveBundler: true }).storage).toEqual(operator)
  })
  test("storage 'user' uploads data items to Turbo (default endpoints)", () => {
    expect(resolvePublishPayment({ payment: { storage: 'user' } }).storage).toEqual({
      payer: 'user',
      path: 'bundler',
      uploadTo: 'turbo',
      turbo: { uploadUrl: 'https://upload.ardrive.io', paymentUrl: 'https://payment.ardrive.io', paidBy: [] },
    })
  })
  test("storage 'user' takes custom Turbo endpoints and paidBy", () => {
    const { turbo } = resolvePublishPayment({
      payment: {
        storage: 'user',
        userStorage: { uploadUrl: 'https://up.example/', paymentUrl: 'https://pay.example', paidBy: ['0xapp'] },
      },
    }).storage
    expect(turbo).toEqual({ uploadUrl: 'https://up.example', paymentUrl: 'https://pay.example', paidBy: ['0xapp'] })
  })
})

describe('assertPublishPaymentConfig', () => {
  const rejects = (config: Parameters<typeof assertPublishPaymentConfig>[0], message: string) => {
    expect(() => assertPublishPaymentConfig(config)).toThrow(PublishPaymentConfigError)
    expect(() => assertPublishPaymentConfig(config)).toThrow(message)
  }

  test('no payment config is always fine', () => {
    expect(() => assertPublishPaymentConfig({ thirdweb: { sponsorGas: false } })).not.toThrow()
  })
  test("gas 'sponsored' needs a sender that can be sponsored", () => {
    rejects({ payment: { gas: 'sponsored' } }, 'connected wallet')
  })
  test("gas 'sponsored' contradicts sponsorGas false", () => {
    rejects({ useModularExecutor: true, thirdweb: { sponsorGas: false }, payment: { gas: 'sponsored' } }, 'sponsorGas is false')
  })
  test("gas 'user' contradicts sponsorGas true", () => {
    rejects({ useModularExecutor: true, thirdweb: { sponsorGas: true }, payment: { gas: 'user' } }, 'sponsorGas is true')
  })
  test("gas 'user' contradicts a paymasterUrl on the EIP-7702 sender", () => {
    rejects({ bundlerUrl: 'https://b', paymasterUrl: 'https://p', payment: { gas: 'user' } }, 'paymasterUrl is set')
  })
  test('consistent configs pass', () => {
    expect(() => assertPublishPaymentConfig({ useModularExecutor: true, payment: { gas: 'sponsored' } })).not.toThrow()
    expect(() => assertPublishPaymentConfig({ bundlerUrl: 'https://b', payment: { gas: 'user' } })).not.toThrow()
    expect(() => assertPublishPaymentConfig({ payment: { gas: 'user', storage: 'operator' } })).not.toThrow()
  })
  test('useArweaveBundler false is refused: the L1 upload path is gone', () => {
    rejects({ useArweaveBundler: false }, 'useArweaveBundler: false is no longer supported')
    rejects({ useArweaveBundler: false, payment: { storage: 'user' } }, 'useArweaveBundler: false is no longer supported')
    expect(() => assertPublishPaymentConfig({ useArweaveBundler: true })).not.toThrow()
  })
  test("userStorage needs storage 'user'", () => {
    rejects({ payment: { userStorage: { provider: 'turbo' } } }, "payment.storage is not 'user'")
  })
  test("confirmSelfPay needs whenSponsorDeclines 'user': nothing else calls it", () => {
    rejects({ bundlerUrl: 'https://b', payment: { confirmSelfPay: async () => true } }, "payment.whenSponsorDeclines is not 'user'")
  })
  test('sponsorPaymaster alone is fine: the sponsor status read uses it without the fallback', () => {
    expect(() =>
      assertPublishPaymentConfig({ bundlerUrl: 'https://b', payment: { sponsorPaymaster: '0x' + '5'.repeat(40) } }),
    ).not.toThrow()
  })
  test('sponsorPaymaster needs the EIP-7702 sender: its deposit is read on EntryPoint v0.8', () => {
    const sponsorPaymaster = '0x' + '5'.repeat(40)
    rejects({ useModularExecutor: true, payment: { sponsorPaymaster } }, 'payment.sponsorPaymaster')
    rejects({ payment: { sponsorPaymaster } }, 'payment.sponsorPaymaster')
  })
  test('rejects a fallback without a separate paymasterUrl', () => {
    rejects({ bundlerUrl: 'https://b', payment: { whenSponsorDeclines: 'user' } }, 'paymasterUrl')
    rejects({ bundlerUrl: 'https://b', paymasterUrl: 'https://b', payment: { whenSponsorDeclines: 'user' } }, 'paymasterUrl')
    rejects({ bundlerUrl: 'https://b/rpc', paymasterUrl: 'https://b/rpc/', payment: { whenSponsorDeclines: 'user' } }, 'paymasterUrl')
  })
  test("rejects a fallback when gas is 'user'", () => {
    rejects({ bundlerUrl: 'https://b', payment: { gas: 'user', whenSponsorDeclines: 'user' } }, 'whenSponsorDeclines')
  })
  test('rejects a fallback on a non-eip7702 sender', () => {
    rejects({ useModularExecutor: true, payment: { whenSponsorDeclines: 'user' } }, 'whenSponsorDeclines')
    rejects({ payment: { whenSponsorDeclines: 'user' } }, 'whenSponsorDeclines')
  })
  test('a fallback with a separate paymasterUrl passes', () => {
    expect(() =>
      assertPublishPaymentConfig({ bundlerUrl: 'https://b', paymasterUrl: 'https://p', payment: { whenSponsorDeclines: 'user' } }),
    ).not.toThrow()
    expect(() => assertPublishPaymentConfig({ bundlerUrl: 'https://b', payment: { whenSponsorDeclines: 'fail' } })).not.toThrow()
  })
  test("storage 'user' passes", () => {
    expect(() => assertPublishPaymentConfig({ payment: { storage: 'user' } })).not.toThrow()
  })
})
