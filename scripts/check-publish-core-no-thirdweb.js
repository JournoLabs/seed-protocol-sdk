#!/usr/bin/env node
/**
 * Fail if `@seedprotocol/publish`'s core entry (src/index.ts) reaches `thirdweb` through static
 * imports. thirdweb is an optional peer, so a static import in the core graph breaks every app
 * that doesn't install it. Thirdweb code belongs behind `@seedprotocol/publish/thirdweb`, or in a
 * dynamic `await import()` that runs only on a Thirdweb path. `import type` is erased and allowed.
 *
 * Usage: node scripts/check-publish-core-no-thirdweb.js
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findStaticImports } from './lib/import-graph.js'

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Static `thirdweb` imports reachable from `entry` (see findStaticImports). */
export function findThirdwebImports(srcDir, entry) {
  return findStaticImports(srcDir, entry, (spec) => /^thirdweb(\/|$)/.test(spec), {
    aliases: { '~/': srcDir },
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const srcDir = path.join(rootDir, 'packages/publish/src')
  const { reached, imports } = findThirdwebImports(srcDir, path.join(srcDir, 'index.ts'))
  if (imports.length > 0) {
    console.error('[publish-core-no-thirdweb] the core entry statically imports thirdweb:')
    for (const { spec, chain } of imports) console.error(`  '${spec}' in ${chain.join(' -> ')}`)
    console.error('Move the code behind @seedprotocol/publish/thirdweb, or load it with a dynamic import on a Thirdweb path.')
    process.exit(1)
  }
  console.log(`[publish-core-no-thirdweb] OK — ${reached} files reachable from packages/publish/src/index.ts`)
}
