const TX_ID = /^[A-Za-z0-9_-]{43}$/
const BYTES32 = /^0x[0-9a-fA-F]{64}$/
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/**
 * The Arweave transaction id a `storage_transaction_id` attestation holds, given the EAS type of
 * its schema and its decoded value; undefined when none can be read.
 */
export function storageTransactionIdOf(easType: string, value: string): string | undefined {
  if (easType !== 'bytes32') return TX_ID.test(value) ? value : undefined
  // The legacy schema holds the id's 32 bytes. Some items hold a small number there instead.
  if (!BYTES32.test(value) || BigInt(value) < 2n ** 32n) return undefined
  const bits = `${BigInt(value).toString(2).padStart(256, '0')}00`
  return bits.match(/.{6}/g)!.map((six) => BASE64URL[Number.parseInt(six, 2)]).join('')
}
