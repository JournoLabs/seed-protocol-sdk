/**
 * A published post on OP Sepolia, read with `getSeed` and checked against the EAS indexer,
 * arweave.net and a public RPC. Skipped unless SEED_LIVE_NETWORK_TESTS=1.
 *
 *   cd packages/verify && SEED_LIVE_NETWORK_TESTS=1 bunx vitest run __tests__/trialPost.live.test.ts
 */
import { describe, expect, it } from 'vitest'

// A relative import: query's tests depend on this package, so a dependency back would be a cycle.
import { getSeed } from '../../query/src/index.node.js'
import { verifySeed } from '../src/index.js'

const runLive = process.env.SEED_LIVE_NETWORK_TESTS === '1'

const SEED_UID = '0xa313944ea62a86bfbb9db2d9be984d7ad8641eead88d5769500de5f6c3bdb3eb'
const VERSION_UID = '0xe78761e0a0c37ccb8d0447e40e34d2b124e85bd708b3a670ad7c3cd5c185a583'
/** When the indexer recorded the Version's last property. */
const AS_OF = 1793799143
/** The data item holding the post's Html. */
const HTML_TX = 'BYJrg22JxfCmojxSTVkNfaux2feYTUJaPOd-4abTCAI'

describe.skipIf(!runLive)('the OP Sepolia trial post', () => {
  it('passes values, attestations, storage and, with an RPC, revocation', async () => {
    const record = await getSeed(SEED_UID, { cache: false })
    expect(record?.versionUid).toBe(VERSION_UID)

    const result = await verifySeed(record!, {
      asOf: AS_OF,
      gateways: ['https://arweave.net'],
      rpcUrl: 'https://sepolia.optimism.io',
    })

    // A check's detail names what failed or wasn't checked, so it is compared along with the status.
    for (const check of ['attestations', 'values', 'storage', 'revocation'] as const) {
      const { status, detail } = result[check]
      expect({ check, status, detail }).toMatchObject({ check, status: 'passed' })
    }
    expect(result.storage.items!.map((item) => item.detail).join(' ')).toContain(HTML_TX)
    // Without `unconfirmed`, so revocation and the data were read on chain.
    expect(result.attestations.detail).not.toContain('not confirmed on chain')
  }, 120_000)
})
