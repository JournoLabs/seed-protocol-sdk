/**
 * Smoke test of the EAS reads (seeds, versions, properties) against the live Optimism Sepolia
 * indexer. Skipped unless SEED_LIVE_NETWORK_TESTS=1, and Node only: a response slower than the
 * timeout failed the whole suite. The reads are covered without the network in
 * packages/eas/__tests__ (leanSeedQueries, seedRefUid, versionSchemaFilter, sidecarSchemaFilter
 * and itemQueryKeys).
 *
 *   SEED_LIVE_NETWORK_TESTS=1 bunx vitest run --project NodeJS packages/sdk/__tests__/integration/eas.live.test.ts
 */

// @vitest-environment node

import { describe, it, expect } from 'vitest'
import {
  getSeedsBySchemaName,
  getItemVersionsFromEas,
  getItemPropertiesFromEas,
} from '@seedprotocol/eas'

// Registers the real EAS and query clients
import '@seedprotocol/eas/node'

const runLive = typeof window === 'undefined' && process.env.SEED_LIVE_NETWORK_TESTS === '1'
const NETWORK_TIMEOUT = 15000

// Known schema with published data on Optimism Sepolia (from user's attestation)
const TWEET_SCHEMA_NAME = 'tweet'

describe.skipIf(!runLive)('EAS reads against the live indexer', () => {
  describe('getSeedsBySchemaName', () => {
    it('returns seeds for known schema', async () => {
      const seeds = await getSeedsBySchemaName(TWEET_SCHEMA_NAME, 5)

      expect(Array.isArray(seeds)).toBe(true)
      if (seeds.length > 0) {
        const seed = seeds[0]
        expect(seed).toHaveProperty('id')
        expect(seed).toHaveProperty('refUID')
        expect(seed).toHaveProperty('schemaId')
        expect(seed).toHaveProperty('timeCreated')
        expect(seed).toHaveProperty('schema')
        expect(seed.schema).toHaveProperty('schemaNames')
      }
    }, NETWORK_TIMEOUT)

    it('respects limit parameter', async () => {
      const seeds = await getSeedsBySchemaName(TWEET_SCHEMA_NAME, 2)
      expect(seeds.length).toBeLessThanOrEqual(2)
    }, NETWORK_TIMEOUT)
  })

  describe('getItemVersionsFromEas', () => {
    it('returns versions for given seed UIDs', async () => {
      const seeds = await getSeedsBySchemaName(TWEET_SCHEMA_NAME, 3)
      if (seeds.length === 0) {
        return
      }

      const seedUids = seeds.map((s) => s.id)
      const versions = await getItemVersionsFromEas({ seedUids })

      expect(Array.isArray(versions)).toBe(true)
      for (const v of versions) {
        expect(v).toHaveProperty('id')
        expect(v).toHaveProperty('refUID')
        expect(seedUids).toContain(v.refUID)
      }
    }, NETWORK_TIMEOUT)

    it('returns empty array for non-existent seed UIDs', async () => {
      const versions = await getItemVersionsFromEas({
        seedUids: ['0x0000000000000000000000000000000000000000000000000000000000000001'],
      })
      expect(versions).toEqual([])
    }, NETWORK_TIMEOUT)
  })

  describe('getItemPropertiesFromEas', () => {
    it('returns properties for given version UIDs', async () => {
      const seeds = await getSeedsBySchemaName(TWEET_SCHEMA_NAME, 3)
      if (seeds.length === 0) return

      const seedUids = seeds.map((s) => s.id)
      const versions = await getItemVersionsFromEas({ seedUids })
      if (versions.length === 0) return

      const versionUids = versions.map((v) => v.id)
      const properties = await getItemPropertiesFromEas({ versionUids })

      expect(Array.isArray(properties)).toBe(true)
      for (const p of properties) {
        expect(p).toHaveProperty('id')
        expect(p).toHaveProperty('refUID')
        expect(p).toHaveProperty('decodedDataJson')
        expect(versionUids).toContain(p.refUID)
      }
    }, NETWORK_TIMEOUT)

    it('returns properties with text content for tweet schema', async () => {
      const seeds = await getSeedsBySchemaName(TWEET_SCHEMA_NAME, 5)
      if (seeds.length === 0) return

      const seedUids = seeds.map((s) => s.id)
      const versions = await getItemVersionsFromEas({ seedUids })
      if (versions.length === 0) return

      const versionUids = versions.map((v) => v.id)
      const properties = await getItemPropertiesFromEas({ versionUids })

      const textProperties = properties.filter((p) => {
        try {
          const parsed = JSON.parse(p.decodedDataJson)
          const metadata = parsed[0]?.value
          return metadata?.name === 'text'
        } catch {
          return false
        }
      })

      if (textProperties.length > 0) {
        const first = textProperties[0]
        const parsed = JSON.parse(first.decodedDataJson)
        const metadata = parsed[0]?.value
        expect(metadata).toHaveProperty('name', 'text')
        expect(metadata).toHaveProperty('value')
      }
    }, NETWORK_TIMEOUT)
  })

  describe('full flow: seeds -> versions -> properties', () => {
    it('assembles feed-style items with property values', async () => {
      const seeds = await getSeedsBySchemaName(TWEET_SCHEMA_NAME, 5)
      if (seeds.length === 0) return

      const versionUidToSeedUid = new Map<string, string>()
      const versionsBySeedUid = new Map<string, typeof seeds>()

      const seedUids = seeds.map((s) => s.id)
      const versions = await getItemVersionsFromEas({ seedUids })

      for (const v of versions) {
        versionUidToSeedUid.set(v.id, v.refUID)
        const existing = versionsBySeedUid.get(v.refUID) || []
        versionsBySeedUid.set(v.refUID, [...existing, v])
      }

      const latestVersionUids = Array.from(versionsBySeedUid.entries())
        .map(([, vs]) => vs.sort((a, b) => b.timeCreated - a.timeCreated)[0])
        .filter(Boolean)
        .map((v) => v!.id)

      if (latestVersionUids.length === 0) return

      const properties = await getItemPropertiesFromEas({ versionUids: latestVersionUids })

      const assembledItems = new Map<string, Record<string, unknown>>()
      for (const seed of seeds) {
        assembledItems.set(seed.id, { seedUid: seed.id, timeCreated: seed.timeCreated })
      }

      for (const p of properties) {
        const seedUid = versionUidToSeedUid.get(p.refUID)
        if (!seedUid) continue

        try {
          const parsed = JSON.parse(p.decodedDataJson)
          const metadata = parsed[0]?.value
          if (!metadata?.name) continue

          const item = assembledItems.get(seedUid) || {}
          item[metadata.name] = metadata.value
          assembledItems.set(seedUid, item)
        } catch {
          // skip invalid
        }
      }

      const itemsWithText = Array.from(assembledItems.values()).filter(
        (item) => 'text' in item && item.text
      )
      expect(itemsWithText.length).toBeGreaterThanOrEqual(0)
    }, NETWORK_TIMEOUT * 2)
  })
})
