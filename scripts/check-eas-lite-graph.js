#!/usr/bin/env node
/**
 * Fail if `@seedprotocol/eas/lite` (src/lite/index.ts) reaches a GraphQL client, TanStack Query,
 * undici or debug through static imports. Verification code loads this entry, so it stays free of
 * the EAS client (ADR 0042). `import type` is erased and allowed.
 *
 * Usage: node scripts/check-eas-lite-graph.js
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findStaticImports } from './check-publish-core-no-thirdweb.js'

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

const FORBIDDEN = /^(graphql|graphql-request|@graphql-typed-document-node\/[^/]+|@tanstack\/[^/]+|undici|debug)(\/|$)/

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const srcDir = path.join(rootDir, 'packages/eas/src')
  const { reached, imports } = findStaticImports(srcDir, path.join(srcDir, 'lite/index.ts'), (spec) =>
    FORBIDDEN.test(spec),
  )
  if (imports.length > 0) {
    console.error('[eas-lite-graph] @seedprotocol/eas/lite statically imports:')
    for (const { spec, chain } of imports) console.error(`  '${spec}' in ${chain.join(' -> ')}`)
    console.error('Move what lite needs into a file that does not import these.')
    process.exit(1)
  }
  console.log(`[eas-lite-graph] OK — ${reached} files reachable from packages/eas/src/lite/index.ts`)
}
