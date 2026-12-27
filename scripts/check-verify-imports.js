#!/usr/bin/env node
/**
 * Fail if `@seedprotocol/verify` (src/index.ts) imports anything but its own files,
 * `@seedprotocol/eas/lite`, `@noble/hashes/*` and `@noble/curves/*`. A third party runs this
 * package to check a record, so it loads no SDK, EAS client or wallet library. Static imports and
 * `import('…')` both count. `import type` is erased and allowed.
 *
 * Usage: node scripts/check-verify-imports.js
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findStaticImports } from './check-publish-core-no-thirdweb.js'

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

const ALLOWED = /^(@seedprotocol\/eas\/lite$|@noble\/(hashes|curves)\/)/

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const srcDir = path.join(rootDir, 'packages/verify/src')
  const { reached, imports } = findStaticImports(
    srcDir,
    path.join(srcDir, 'index.ts'),
    (spec) => !spec.startsWith('.') && !ALLOWED.test(spec),
    { dynamic: true },
  )
  if (imports.length > 0) {
    console.error('[verify-imports] @seedprotocol/verify imports:')
    for (const { spec, chain } of imports) console.error(`  '${spec}' in ${chain.join(' -> ')}`)
    console.error('Only relative files, @seedprotocol/eas/lite, @noble/hashes/* and @noble/curves/* are allowed.')
    process.exit(1)
  }
  console.log(`[verify-imports] OK — ${reached} files reachable from packages/verify/src/index.ts`)
}
