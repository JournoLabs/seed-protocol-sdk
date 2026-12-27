import { describe, expect, it } from 'vitest'
import { attestationUid, schemaUid, type AttestationUidInput } from '../src/lite/index.js'

// Expected values: ethers `solidityPackedKeccak256` over
// [bytes32, address, address, uint64, uint64, bool, bytes32, bytes, uint32 0] for attestations,
// and [string, address, bool] for schemas.
const row: AttestationUidInput = {
  schema: `0x${'11'.repeat(32)}`,
  recipient: `0x${'22'.repeat(20)}`,
  attester: `0x${'ab'.repeat(20)}`,
  time: 1766800000,
  expirationTime: 1900000000,
  revocable: true,
  refUID: `0x${'33'.repeat(32)}`,
  data: '0xdeadbeef00',
}
const uid = '0xddcff32d33df68592fa311b7564b2c10b7ebe489aab135b9ce2fbcb3c4baa5e5'

describe('attestationUid', () => {
  it('matches the packed keccak256 EAS computes', () => {
    expect(attestationUid(row)).toBe(uid)
    expect(attestationUid({ ...row, revocable: false, expirationTime: 0, data: '0x' })).toBe(
      '0x55c4a8b58a265f3a7dfc10ccf8413e2d99db2f77b52a19382370ce77a490811e',
    )
  })

  it('covers time', () => {
    expect(attestationUid({ ...row, time: row.time + 3 })).toBe(
      '0x4e9f25a6675ae1e2b60ac99d725d57c9781d7d33cc8230bb9fc93e99978db59c',
    )
  })

  it('takes the collision bump as the last field', () => {
    expect(attestationUid(row, 0)).toBe(uid)
    expect(attestationUid(row, 1)).toBe('0xbf4837c90a1be33a71242531b885fdb193a7f0c94df11f927a52ffe9357e666b')
    expect(() => attestationUid(row, 2 ** 32)).toThrow()
  })

  it('ignores hex case', () => {
    expect(attestationUid({ ...row, attester: `0x${'AB'.repeat(20)}`, data: '0xDEADBEEF00' })).toBe(uid)
  })

  it('throws on a field of the wrong size', () => {
    expect(() => attestationUid({ ...row, refUID: '0x33' })).toThrow()
    expect(() => attestationUid({ ...row, attester: row.schema })).toThrow()
    expect(() => attestationUid({ ...row, time: -1 })).toThrow()
  })
})

describe('schemaUid', () => {
  it('matches the packed keccak256 the SchemaRegistry computes', () => {
    expect(schemaUid('string title', `0x${'00'.repeat(20)}`, true)).toBe(
      '0x1ea9eab5cdf2c82a2ca64c931932c0a10cf8a0ce50f9de4bcff1be2a5ca89ed7',
    )
    expect(schemaUid('string title', `0x${'ab'.repeat(20)}`, false)).toBe(
      '0x14856c8e56800c5ca6e7a5379212e9b665abc49852e165fe40112405ba15e3ab',
    )
  })
})
