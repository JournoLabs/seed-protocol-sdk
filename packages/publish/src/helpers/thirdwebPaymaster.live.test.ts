import { describe, expect, test } from 'bun:test'
import { entryPoint06Address } from 'viem/account-abstraction'

/**
 * Whether thirdweb's bundler answers the ERC-7677 paymaster methods on OP Sepolia, which
 * `createManagedAccountTxSender` calls when its `paymasterUrl` is thirdweb's bundler (plan item 2.2:
 * an external wallet as the ManagedAccount's admin, sponsored by thirdweb). thirdweb's own smart
 * wallet calls `pm_sponsorUserOperation` instead, asked here too for comparison.
 *
 * A method the bundler answers with a result, or with an error about the UserOp, is supported; a
 * "method not found" (-32601) is not. The UserOp is a stand-in from an undeployed account, so a
 * validation error is expected and still counts. Each answer is logged.
 *
 * Skipped unless SEED_LIVE_NETWORK_TESTS=1 and SEED_THIRDWEB_CLIENT_ID (a thirdweb client id) are set:
 *
 *   SEED_LIVE_NETWORK_TESTS=1 SEED_THIRDWEB_CLIENT_ID=... bun test src/helpers/thirdwebPaymaster.live.test.ts
 */
const clientId = process.env.SEED_THIRDWEB_CLIENT_ID
const runLive = process.env.SEED_LIVE_NETWORK_TESTS === '1' && !!clientId

const OP_SEPOLIA = 11155420
/** thirdweb's EntryPoint v0.6 bundler, which `getManagedAccountWallet` uses by default. */
const BUNDLER = `https://${OP_SEPOLIA}.bundler.thirdweb.com`

/** An EntryPoint v0.6 UserOp from an address with no code, with stand-in gas and signature. */
const userOp = {
  sender: '0x00000000000000000000000000000000005eed01',
  nonce: '0x0',
  initCode: '0x',
  callData: '0x',
  callGasLimit: '0x186a0',
  verificationGasLimit: '0x186a0',
  preVerificationGas: '0xc350',
  maxFeePerGas: '0x3b9aca00',
  maxPriorityFeePerGas: '0x3b9aca00',
  paymasterAndData: '0x',
  signature: `0x${'ff'.repeat(65)}`,
}

type RpcAnswer = { result?: unknown; error?: { code?: number; message?: string } }

async function ask(method: string, params: unknown[]): Promise<RpcAnswer> {
  const response = await fetch(BUNDLER, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-client-id': clientId! },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const answer = (await response.json()) as RpcAnswer
  console.log(`${method} (HTTP ${response.status}):`, JSON.stringify(answer))
  return answer
}

const supported = (answer: RpcAnswer) =>
  answer.result !== undefined ||
  (answer.error !== undefined && answer.error.code !== -32601 && !/method not found|not supported|unknown method/i.test(answer.error.message ?? ''))

describe.skipIf(!runLive)("thirdweb's bundler as an ERC-7677 paymaster on OP Sepolia", () => {
  const chainId = `0x${OP_SEPOLIA.toString(16)}`

  test('answers pm_getPaymasterStubData', async () => {
    expect(supported(await ask('pm_getPaymasterStubData', [userOp, entryPoint06Address, chainId, {}]))).toBe(true)
  }, 30_000)

  test('answers pm_getPaymasterData', async () => {
    expect(supported(await ask('pm_getPaymasterData', [userOp, entryPoint06Address, chainId, {}]))).toBe(true)
  }, 30_000)

  test('answers pm_sponsorUserOperation, the method thirdweb itself calls', async () => {
    expect(supported(await ask('pm_sponsorUserOperation', [userOp, entryPoint06Address]))).toBe(true)
  }, 30_000)
})
