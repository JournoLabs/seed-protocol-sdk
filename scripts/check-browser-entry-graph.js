#!/usr/bin/env node
/**
 * Fail if a browser-reachable Seed entry statically imports a Node built-in, drizzle-orm/migrator or
 * js-sha3, or imports undici, @seedprotocol/eas/node or @seedprotocol/arweave/node statically or
 * dynamically. `import type` is erased and allowed. A dynamic import isn't followed.
 *
 * Usage: node scripts/check-browser-entry-graph.js
 */
import { readdirSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findStaticImports } from './lib/import-graph.js'

const packagesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'packages')

const ENTRIES = [
  'query/src/index.ts',
  'eas/src/index.ts',
  'sdk/src/index.ts',
  'sdk/src/platform/index.browser.ts',
  'react/src/index.ts',
]

/** Every file here is an entry too, reached or not. */
const ENTRY_DIRS = ['sdk/src/browser', 'query/src']

const NODE_ONLY = ['query/src/cache/FileCache.ts', 'query/src/index.node.ts', 'query/src/node/']

/** Forbidden in an `import()` too: undici is Node-only, and the /node entries register Node clients over the page's own. */
const FORBIDDEN_ANYWHERE = /^(undici|@seedprotocol\/(eas|arweave)\/node)$/

const forbidden = (spec, _file, { dynamic }) =>
  FORBIDDEN_ANYWHERE.test(spec) ||
  (!dynamic && (isBuiltin(spec) || spec === 'drizzle-orm/migrator' || spec === 'js-sha3'))

/** Forbidden imports reachable from `entries`, with paths relative to `dir` (the packages folder). `@/` is the SDK's source. */
export function findNodeOnlyImports(dir, entries) {
  return findStaticImports(dir, entries, forbidden, {
    aliases: { '@/': path.join(dir, 'sdk/src') },
    dynamic: 'read',
  })
}

const sourceFiles = (dir) =>
  readdirSync(path.join(packagesDir, dir), { recursive: true })
    .map((file) => path.posix.join(dir, file.split(path.sep).join('/')))
    .filter((file) => /\.(ts|tsx|js|mjs)$/.test(file) && !NODE_ONLY.some((skip) => file.startsWith(skip)))

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const entries = [...new Set([...ENTRIES, ...ENTRY_DIRS.flatMap(sourceFiles)])]
  const { reached, imports } = findNodeOnlyImports(packagesDir, entries.map((entry) => path.join(packagesDir, entry)))
  if (imports.length > 0) {
    console.error('[browser-entry-graph] browser entries import Node-only modules:')
    for (const { spec, chain } of imports) console.error(`  '${spec}' in ${chain.join(' -> ')}`)
    process.exit(1)
  }
  console.log(`[browser-entry-graph] OK — ${reached} files reachable from ${entries.length} entries`)
}
