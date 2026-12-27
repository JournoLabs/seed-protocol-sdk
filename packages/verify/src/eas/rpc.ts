import { keccak_256 } from '@noble/hashes/sha3.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'

import { type Io, ServiceError } from './indexer.js'

/** An attestation as the EAS contract stores it. Hex strings are lowercase with a `0x` prefix. */
export type OnChainAttestation = {
  uid: string
  schema: string
  /** Unix seconds. */
  time: number
  /** Unix seconds; 0 when the attestation doesn't expire. */
  expirationTime: number
  /** Unix seconds; 0 when not revoked. */
  revocationTime: number
  refUID: string
  recipient: string
  attester: string
  revocable: boolean
  /** ABI-encoded values. */
  data: string
}

const GET_ATTESTATION = bytesToHex(keccak_256(utf8ToBytes('getAttestation(bytes32)'))).slice(0, 8)

/** The words of the struct, in `Attestation`'s field order; `data` holds the offset of the bytes. */
const HEAD_WORDS = 10
/** The words before the bytes of `data`: the tuple's offset, the head and the length of `data`. */
const DATA_START = HEAD_WORDS + 2

function malformed(what: string): never {
  throw new ServiceError('rpc', `malformed RPC response: ${what}`)
}

/**
 * The return value of `getAttestation`, a tuple with one dynamic member. Only the encoding the
 * contract produces is read: offsets in their canonical places, zero padding, nothing after `data`.
 */
function decodeAttestation(result: string): OnChainAttestation {
  if (!/^0x(?:[0-9a-fA-F]{64})+$/.test(result)) malformed('the result is not a sequence of 32-byte words')
  const words = result.slice(2).toLowerCase().match(/.{64}/g)!
  if (words.length < DATA_START) malformed('the result is shorter than an attestation')

  const word = (index: number): string => words[index]!
  const number = (index: number): bigint => BigInt(`0x${word(index)}`)
  if (number(0) !== 32n) malformed('the struct is not at offset 32')

  // The head starts at word 1.
  const bytes32 = (field: number): string => `0x${word(1 + field)}`
  const seconds = (field: number, name: string): number => {
    const value = number(1 + field)
    // Also covers a word that doesn't fit uint64.
    return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : malformed(`${name} is out of range`)
  }
  const address = (field: number, name: string): string =>
    /^0{24}/.test(word(1 + field)) ? `0x${word(1 + field).slice(24)}` : malformed(`${name} is not an address`)

  const revocable = number(1 + 8)
  if (revocable > 1n) malformed('revocable is not a bool')
  if (number(1 + 9) !== BigInt(HEAD_WORDS * 32)) malformed('data is not at its offset')

  const length = number(DATA_START - 1)
  if (length > BigInt((words.length - DATA_START) * 32)) malformed('data is longer than the result')
  const digits = Number(length) * 2
  if (words.length !== DATA_START + Math.ceil(digits / 64)) malformed('the result continues after data')
  const tail = words.slice(DATA_START).join('')
  if (!/^0*$/.test(tail.slice(digits))) malformed('data is not padded with zeros')

  return {
    uid: bytes32(0),
    schema: bytes32(1),
    time: seconds(2, 'time'),
    expirationTime: seconds(3, 'expirationTime'),
    revocationTime: seconds(4, 'revocationTime'),
    refUID: bytes32(5),
    recipient: address(6, 'recipient'),
    attester: address(7, 'attester'),
    revocable: revocable === 1n,
    data: `0x${tail.slice(0, digits)}`,
  }
}

/**
 * The attestation with this uid, read from the EAS contract at the latest block; null when the
 * contract has none. It doesn't recompute the uid from the fields.
 * @throws ServiceError when `uid` or `contract` is malformed, the request fails, or the answer is
 * not an encoding of the attestation that was asked for
 */
export async function readOnChain(
  rpcUrl: string,
  contract: string,
  uid: string,
  { fetch, signal }: Io,
): Promise<OnChainAttestation | null> {
  try {
    signal?.throwIfAborted()
    if (!/^0x[0-9a-fA-F]{40}$/.test(contract)) throw new ServiceError('rpc', `not a contract address: "${contract}"`)
    if (!/^0x[0-9a-fA-F]{64}$/.test(uid)) throw new ServiceError('rpc', `not an attestation uid: "${uid}"`)
    const wanted = uid.toLowerCase()
    const response = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'eth_call',
        params: [{ to: contract, data: `0x${GET_ATTESTATION}${wanted.slice(2)}` }, 'latest'],
      }),
      signal,
    })
    if (!response.ok) throw new ServiceError('rpc', `RPC answered ${response.status}`)
    const body: unknown = await response.json()
    if (typeof body !== 'object' || body === null || Array.isArray(body)) malformed('the body is not an object')
    const { error, result } = body as { error?: unknown; result?: unknown }
    if (error !== undefined && error !== null) {
      throw new ServiceError('rpc', `RPC refused the call: ${JSON.stringify(error)}`)
    }
    if (typeof result !== 'string') malformed('result is not a string')
    const attestation = decodeAttestation(result)
    // The contract answers a uid it doesn't have with a zeroed struct.
    if (/^0x0{64}$/.test(attestation.uid)) return null
    if (attestation.uid !== wanted) malformed(`the attestation is ${attestation.uid}, not ${wanted}`)
    return attestation
  } catch (error) {
    if (error instanceof ServiceError) throw error
    const reason = error instanceof Error ? error.message : String(error)
    throw new ServiceError('rpc', `RPC request failed: ${reason}`, { cause: error })
  }
}

/**
 * The chain id the RPC serves.
 * @throws ServiceError when the request fails or the answer isn't a chain id
 */
export async function readChainId(rpcUrl: string, { fetch, signal }: Io): Promise<number> {
  try {
    signal?.throwIfAborted()
    const response = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
      signal,
    })
    if (!response.ok) throw new ServiceError('rpc', `RPC answered ${response.status}`)
    const body = (await response.json()) as { result?: unknown } | null
    const result = body?.result
    if (typeof result !== 'string' || !/^0x[0-9a-fA-F]{1,13}$/.test(result)) malformed('result is not a chain id')
    return Number(result)
  } catch (error) {
    if (error instanceof ServiceError) throw error
    const reason = error instanceof Error ? error.message : String(error)
    throw new ServiceError('rpc', `RPC request failed: ${reason}`, { cause: error })
  }
}
