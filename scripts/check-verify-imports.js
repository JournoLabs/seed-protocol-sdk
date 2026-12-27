#!/usr/bin/env node
/**
 * Fail if `@seedprotocol/verify` (src/index.ts) imports anything but its own files,
 * `@seedprotocol/eas/lite`, `@noble/hashes/*` and `@noble/curves/*`. A third party runs this
 * package to check a record, so it uses no SDK, EAS client or wallet library. Static imports,
 * `import('…')`, `import type` and `export type … from` all count: a type-only import ends up in the
 * published .d.ts. A relative path that leaves packages/verify/src fails too.
 *
 * Usage: node scripts/check-verify-imports.js
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findStaticImports } from './check-publish-core-no-thirdweb.js'

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

const ALLOWED = /^(@seedprotocol\/eas\/lite$|@noble\/(hashes|curves)\/)/

/** The findStaticImports matcher: true for an import `srcDir`'s files may not have. */
export function forbiddenVerifyImport(srcDir) {
  return (spec, file) => {
    if (!spec.startsWith('.')) return !ALLOWED.test(spec)
    const [first] = path.relative(srcDir, path.resolve(path.dirname(file), spec)).split(path.sep)
    return first === '..'
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const srcDir = path.join(rootDir, 'packages/verify/src')
  const { reached, imports } = findStaticImports(srcDir, path.join(srcDir, 'index.ts'), forbiddenVerifyImport(srcDir), {
    dynamic: true,
    types: true,
  })
  if (imports.length > 0) {
    console.error('[verify-imports] @seedprotocol/verify imports:')
    for (const { spec, chain } of imports) console.error(`  '${spec}' in ${chain.join(' -> ')}`)
    console.error('Only files in packages/verify/src, @seedprotocol/eas/lite, @noble/hashes/* and @noble/curves/* are allowed.')
    process.exit(1)
  }
  console.log(`[verify-imports] OK — ${reached} files reachable from packages/verify/src/index.ts`)
}
