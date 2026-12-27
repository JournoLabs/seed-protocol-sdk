import { keccak_256 } from '@noble/hashes/sha3.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { describe, expect, it } from 'vitest'

import { ServiceError } from '../src/eas/indexer.js'
import { readOnChain } from '../src/eas/rpc.js'

const RPC = 'http://localhost:8545'
const CONTRACT = '0x4200000000000000000000000000000000000021'
const UID = `0x${'a1'.repeat(32)}`

/**
 * `getAttestation`'s return for the struct below, one 32-byte word per line, as ethers'
 * `AbiCoder.encode` of the tuple gives it.
 */
const WORDS = [
  '0000000000000000000000000000000000000000000000000000000000000020', //  0: offset of the tuple
  'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1', //  1: uid
  'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2', //  2: schema
  '000000000000000000000000000000000000000000000000000000006553f100', //  3: time
  '00000000000000000000000000000000000000000000000000000000713fb300', //  4: expirationTime
  '000000000000000000000000000000000000000000000000000000006b49d200', //  5: revocationTime
  'c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3', //  6: refUID
  '000000000000000000000000d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4', //  7: recipient
  '000000000000000000000000e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5', //  8: attester
  '0000000000000000000000000000000000000000000000000000000000000001', //  9: revocable
  '0000000000000000000000000000000000000000000000000000000000000140', // 10: offset of data in the tuple
  '0000000000000000000000000000000000000000000000000000000000000021', // 11: length of data (33)
  'f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6', // 12: data
  'f600000000000000000000000000000000000000000000000000000000000000', // 13: data, padded
]

const hex = (words: readonly string[]) => `0x${words.join('')}`
const withWord = (index: number, word: string) => hex(WORDS.map((old, i) => (i === index ? word : old)))
const number = (value: bigint | number) => BigInt(value).toString(16).padStart(64, '0')
const ZERO = number(0)

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

function fakeRpc(respond: () => Response | Promise<Response>) {
  const calls: { url: string; body: any }[] = []
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    return respond()
  }) as typeof globalThis.fetch
  return { fetch, calls }
}

const answering = (result: unknown) => fakeRpc(() => json({ jsonrpc: '2.0', id: 1, result }))

const rejectsAsRpc = async (promise: Promise<unknown>, message?: RegExp) => {
  const error = await promise.then(
    (value) => expect.fail(`resolved with ${JSON.stringify(value)}`),
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(ServiceError)
  expect((error as ServiceError).service).toBe('rpc')
  if (message) expect((error as ServiceError).message).toMatch(message)
}

describe('readOnChain', () => {
  it('calls getAttestation(bytes32) on the contract at the latest block', async () => {
    const { fetch, calls } = answering(hex(WORDS))
    await readOnChain(RPC, CONTRACT, `0x${'A1'.repeat(32)}`, { fetch })

    const selector = bytesToHex(keccak_256(utf8ToBytes('getAttestation(bytes32)'))).slice(0, 8)
    expect(calls).toEqual([
      {
        url: RPC,
        body: {
          jsonrpc: '2.0',
          id: 1,
          method: 'eth_call',
          params: [{ to: CONTRACT, data: `0x${selector}${'a1'.repeat(32)}` }, 'latest'],
        },
      },
    ])
  })

  it('decodes every field, with lowercase hex', async () => {
    const { fetch } = answering(`0x${hex(WORDS).slice(2).toUpperCase()}`)

    expect(await readOnChain(RPC, CONTRACT, UID, { fetch })).toEqual({
      uid: UID,
      schema: `0x${'b2'.repeat(32)}`,
      time: 1700000000,
      expirationTime: 1900000000,
      revocationTime: 1800000000,
      refUID: `0x${'c3'.repeat(32)}`,
      recipient: `0x${'d4'.repeat(20)}`,
      attester: `0x${'e5'.repeat(20)}`,
      revocable: true,
      data: `0x${'f6'.repeat(33)}`,
    })
  })

  it('decodes a false bool and empty data', async () => {
    const words = [...WORDS.slice(0, 9), ZERO, WORDS[10]!, ZERO]
    const { fetch } = answering(hex(words))

    expect(await readOnChain(RPC, CONTRACT, UID, { fetch })).toMatchObject({ revocable: false, data: '0x' })
  })

  it('is null when the contract has no attestation with the uid', async () => {
    // The contract returns a zeroed struct.
    const words = [number(0x20), ...Array<string>(9).fill(ZERO), number(0x140), ZERO]
    const { fetch } = answering(hex(words))

    expect(await readOnChain(RPC, CONTRACT, UID, { fetch })).toBeNull()
  })

  it.each([
    ['no contract at the address', '0x'],
    ['not hex', `0x${'zz'.repeat(32)}`],
    ['no 0x prefix', hex(WORDS).slice(2)],
    ['an odd number of digits', `${hex(WORDS)}0`],
    ['a number', 1],
    ['null', null],
    ['missing', undefined],
    ['cut inside the struct', hex(WORDS.slice(0, 10))],
    ['cut before the data length', hex(WORDS.slice(0, 11))],
    ['cut inside the data', hex(WORDS.slice(0, 13))],
    ['a partial last word', hex(WORDS).slice(0, -2)],
    ['followed by another word', hex([...WORDS, ZERO])],
    ['another tuple offset', withWord(0, number(0x40))],
    ['another data offset', withWord(10, number(0x160))],
    ['a huge data offset', withWord(10, 'f'.repeat(64))],
    ['a data length past the end', withWord(11, number(65))],
    ['a data length short of the words', withWord(11, number(32))],
    ['a huge data length', withWord(11, 'f'.repeat(64))],
    ['nonzero data padding', withWord(13, `f601${'0'.repeat(60)}`)],
    ['a bool of 2', withWord(9, number(2))],
    ['a bool with a high bit', withWord(9, `1${'0'.repeat(62)}1`)],
    ['a recipient with high bytes', withWord(7, `01${WORDS[7]!.slice(2)}`)],
    ['an attester with high bytes', withWord(8, `${'0'.repeat(23)}1${'e5'.repeat(20)}`)],
    ['a time over uint64', withWord(3, number(1n << 64n))],
    ['an expiration over uint64', withWord(4, number((1n << 64n) + 1900000000n))],
    ['a revocation time over uint64', withWord(5, number(1n << 255n))],
    ['a time a number cannot hold exactly', withWord(5, number(1n << 53n))],
    ['another attestation', withWord(1, 'a2'.repeat(32))],
    ['a zero uid in a malformed struct', hex([WORDS[0]!, ZERO])],
  ])('rejects a result that is %s', async (_name, result) => {
    await rejectsAsRpc(readOnChain(RPC, CONTRACT, UID, answering(result)), /malformed RPC response/)
  })

  it('rejects a JSON-RPC error', async () => {
    const { fetch } = fakeRpc(() => json({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'reverted' } }))

    await rejectsAsRpc(readOnChain(RPC, CONTRACT, UID, { fetch }), /reverted/)
  })

  it.each([
    ['a network failure', () => Promise.reject(new TypeError('fetch failed'))],
    ['a non-2xx answer', () => json({ jsonrpc: '2.0', id: 1, result: hex(WORDS) }, 503)],
    ['a body that is not JSON', () => new Response('<html>')],
    ['a body that is not an object', () => json([hex(WORDS)])],
    ['a null body', () => json(null)],
  ])('rejects %s', async (_name, respond) => {
    await rejectsAsRpc(readOnChain(RPC, CONTRACT, UID, fakeRpc(respond)))
  })

  it('rejects when aborted, without a request', async () => {
    const { fetch, calls } = answering(hex(WORDS))

    await rejectsAsRpc(readOnChain(RPC, CONTRACT, UID, { fetch, signal: AbortSignal.abort() }))
    expect(calls).toEqual([])
  })

  it.each([
    ['uid', CONTRACT, '0x1234'],
    ['contract', '0x1234', UID],
  ])('rejects a malformed %s, without a request', async (_name, contract, uid) => {
    const { fetch, calls } = answering(hex(WORDS))

    await rejectsAsRpc(readOnChain(RPC, contract, uid, { fetch }))
    expect(calls).toEqual([])
  })
})
