/**
 * A receipt for a published post on OP Sepolia: read with `getSeed`, built with `seedReceipt` and
 * checked with `verifyReceipt` against the EAS indexer and the Arweave gateways. Skipped unless
 * SEED_LIVE_NETWORK_TESTS=1.
 *
 *   cd packages/query && SEED_LIVE_NETWORK_TESTS=1 bunx vitest run __tests__/trialPostReceipt.live.test.ts
 */
import { describe, expect, it } from 'vitest'

import { verifyReceipt } from '@seedprotocol/verify'

import { getSeed, seedReceipt } from '../src/index.node'

const runLive = process.env.SEED_LIVE_NETWORK_TESTS === '1'

const SEED_UID = '0xa313944ea62a86bfbb9db2d9be984d7ad8641eead88d5769500de5f6c3bdb3eb'
const VERSION_UID = '0xe78761e0a0c37ccb8d0447e40e34d2b124e85bd708b3a670ad7c3cd5c185a583'
/** The data item holding the post's Html. */
const HTML_TX = 'BYJrg22JxfCmojxSTVkNfaux2feYTUJaPOd-4abTCAI'

describe.skipIf(!runLive)('a receipt for the OP Sepolia trial post', () => {
  it('claims every value shown and passes attestations, values and storage', async () => {
    const record = await getSeed(SEED_UID, { cache: false })
    expect(record?.versionUid).toBe(VERSION_UID)

    const built = await seedReceipt(record!)
    if (!built.receipt) throw new Error(built.reason)
    expect(built.leftOut).toEqual([])
    expect(built.receipt.asOf).toBe(record!.readAt)
    expect(built.receipt.properties.length).toBeGreaterThan(0)
    expect(built.receipt.storage.map((entry) => entry.txId)).toContain(HTML_TX)

    const result = await verifyReceipt(built.receipt)

    for (const check of ['attestations', 'values', 'storage'] as const) {
      const { status, detail } = result[check]
      expect(status, `${check}: ${detail}`).toBe('passed')
    }
  }, 120_000)
})
