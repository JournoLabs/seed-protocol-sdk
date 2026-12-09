import { describe, expect, it } from 'bun:test'
import {
  PUBLISHED_BY_SCHEMA_NAME,
  hashPublishedByBatch,
  getPublishedBySchemaUid,
  encodePublishedByAttestationData,
  collectPublishedBatch,
} from './index.ts'
import { ZERO_BYTES32 } from '../../helpers/easDirect.ts'

const uid = (n: string) => ('0x' + n.repeat(64).slice(0, 64)) as `0x${string}`

describe('publishedBy encode + collect', () => {
  it('getPublishedBySchemaUid is the UID registered with the zero resolver, revocable', () => {
    // SchemaRegistry.getSchemaUID(PUBLISHED_BY_SCHEMA_DEF, zeroAddress, true) from eas-sdk 2.10.0.
    expect(getPublishedBySchemaUid()).toBe('0x8856401efbc464e86c8c4077ded3c6dc4a9d4f8d398a7c1047c2bde9d8f40818')
    expect(PUBLISHED_BY_SCHEMA_NAME).toBe('seedprotocol.publishedBy')
  })

  it('encodePublishedByAttestationData produces non-empty hex for both modes', () => {
    const seedUid = uid('a')
    const versionUid = uid('b')
    const props = [uid('c'), uid('d')]
    const batchHash = hashPublishedByBatch([seedUid, versionUid, ...props])

    const withUids = encodePublishedByAttestationData({
      seedUid,
      versionUid,
      attestationUids: [seedUid, versionUid, ...props],
      batchHash,
      toolName: 'TestTool',
      toolVersion: '0.1.0',
    })
    expect(withUids.startsWith('0x')).toBe(true)
    expect(withUids.length).toBeGreaterThan(10)

    const hashOnly = encodePublishedByAttestationData({
      seedUid,
      versionUid,
      attestationUids: [],
      batchHash,
      toolName: 'TestTool',
      toolVersion: '0.1.0',
    })
    expect(hashOnly.startsWith('0x')).toBe(true)
    expect(hashOnly).not.toBe(withUids)
  })

  it('collectPublishedBatch dedupes and skips placeholders', () => {
    const seedUid = uid('1')
    const versionUid = uid('2')
    const prop = uid('3')
    const batch = collectPublishedBatch({
      seedUid,
      versionUid,
      extraUids: [seedUid, prop, ZERO_BYTES32, null, prop],
    })
    expect(batch).not.toBeNull()
    expect(batch!.seedUid.toLowerCase()).toBe(seedUid.toLowerCase())
    expect(batch!.versionUid?.toLowerCase()).toBe(versionUid.toLowerCase())
    expect(batch!.attestationUids.map((u) => u.toLowerCase())).toEqual([
      seedUid.toLowerCase(),
      versionUid.toLowerCase(),
      prop.toLowerCase(),
    ])
  })

  it('collectPublishedBatch returns null for invalid seedUid', () => {
    expect(collectPublishedBatch({ seedUid: ZERO_BYTES32 })).toBeNull()
    expect(collectPublishedBatch({ seedUid: '' })).toBeNull()
  })
})
