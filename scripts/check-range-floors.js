#!/usr/bin/env node
/**
 * Fails when a dependency range in a published package starts at a version with a high or critical
 * advisory. `bun audit` (check-audit.js) reads bun.lock, so it sees only the versions installed
 * here; a consumer can already have the lowest version a range admits, and gets no warning from it.
 *
 * Reads `dependencies`, `peerDependencies` and `optionalDependencies` of every package that isn't
 * private, and asks the npm registry about the floor of each `||` alternative. Only floors are
 * checked: an advisory that affects later versions in the range but not its floor isn't reported.
 *
 * There is no baseline. The fix is to raise the floor past the advisory. This needs the network and
 * its result can change with no change to the repo, so it runs in .github/workflows/audit.yml, not
 * in `bun run test`. That job installs nothing, so this file imports no npm package.
 */

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkedAdvisories } from './check-audit.js'

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const ADVISORY_URL = 'https://registry.npmjs.org/-/npm/v1/security/advisories/bulk'
const FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies']

/** `^`, `~`, `>=` or nothing, then a version whose minor and patch may be left out. */
const COMPARATOR = /^(?:\^|~|>=)?\s*(\d+)(?:\.(\d+)(?:\.(\d+)(-[0-9A-Za-z.-]+)?)?)?$/

/**
 * The lowest version of each `||` alternative in a range. Throws on a form the manifests don't use
 * today (`*`, `<3`, `>=1 <2`, a tag), so that such a range can't go unchecked.
 * @param {string} range
 * @returns {string[]}
 */
export function rangeFloors(range) {
  return range.split('||').map((alternative) => {
    const match = COMPARATOR.exec(alternative.trim())
    if (!match) throw new Error(`can't read the range ${JSON.stringify(range)}`)
    const [, major, minor = '0', patch = '0', prerelease = ''] = match
    return `${major}.${minor}.${patch}${prerelease}`
  })
}

/**
 * Every distinct floor in the manifests' published ranges, with the ranges it comes from, sorted by
 * package name.
 * @param {Array<Record<string, any>>} manifests
 * @returns {Array<{ package: string, version: string, from: string[] }>}
 */
export function publishedFloors(manifests) {
  const floors = new Map()
  for (const manifest of manifests) {
    if (manifest.private) continue
    for (const field of FIELDS) {
      for (const [pkg, range] of Object.entries(manifest[field] ?? {})) {
        if (range.startsWith('workspace:')) continue
        let versions
        try {
          versions = rangeFloors(range)
        } catch (error) {
          throw new Error(`${manifest.name} ${field} ${pkg}: ${error.message}`)
        }
        for (const version of versions) {
          const key = `${pkg}@${version}`
          if (!floors.has(key)) floors.set(key, { package: pkg, version, from: [] })
          floors.get(key).from.push(`${manifest.name} ${field} "${range}"`)
        }
      }
    }
  }
  return [...floors.values()].sort((a, b) => a.package.localeCompare(b.package))
}

/**
 * The floors with a high or critical advisory. The registry doesn't say which of a package's
 * versions an advisory matched, so each query carries at most one version per package.
 * @param {ReturnType<typeof publishedFloors>} floors
 * @param {(versions: Record<string, string[]>) => Promise<Parameters<typeof checkedAdvisories>[0]>} query
 */
export async function vulnerableFloors(floors, query) {
  const batches = []
  for (const floor of floors) {
    let batch = batches.find((b) => !b.has(floor.package))
    if (!batch) batches.push((batch = new Map()))
    batch.set(floor.package, floor)
  }
  const found = await Promise.all(
    batches.map(async (batch) => {
      const report = await query(Object.fromEntries([...batch].map(([pkg, floor]) => [pkg, [floor.version]])))
      const advisories = checkedAdvisories(report)
      return [...batch.values()].map((floor) => ({
        ...floor,
        advisories: advisories.filter((a) => a.package === floor.package),
      }))
    }),
  )
  return found.flat().filter((floor) => floor.advisories.length > 0)
}

async function queryRegistry(versions) {
  const response = await fetch(ADVISORY_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(versions),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`the npm advisory endpoint answered ${response.status}`)
  return response.json()
}

async function main() {
  const packagesDir = path.join(rootDir, 'packages')
  const manifests = readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => JSON.parse(readFileSync(path.join(packagesDir, entry.name, 'package.json'), 'utf8')))
  const floors = publishedFloors(manifests)
  const vulnerable = await vulnerableFloors(floors, queryRegistry)

  for (const floor of vulnerable) {
    console.error(`[check-range-floors] ${floor.package} ${floor.version} is the lowest version admitted by:`)
    for (const from of floor.from) console.error(`  ${from}`)
    for (const a of floor.advisories) {
      console.error(`  ${a.severity}: ${a.title} (${a.vulnerableVersions})`)
      console.error(`    ${a.url}`)
    }
  }
  if (vulnerable.length > 0) {
    console.error('[check-range-floors] Raise each range past its advisories.')
    process.exit(1)
  }
  console.log(`[check-range-floors] ${floors.length} floors, none with a high or critical advisory`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main()
  } catch (error) {
    console.error(`[check-range-floors] ${error.message}`)
    process.exit(1)
  }
}
