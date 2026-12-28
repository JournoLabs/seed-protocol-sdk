/**
 * Walks the imports of source files, for the checks that keep a package out of an entry's graph
 * (check-browser-entry-graph.js, check-publish-core-no-thirdweb.js and others).
 */
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'

// `import x from 'y'`, `import { x } from 'y'`, `import 'y'`, `export { x } from 'y'`, `export * from 'y'`.
// `import type` / `export type` are left out: TypeScript erases them.
const STATIC_IMPORT = /(?:^|[\n;])\s*(?:import|export)(?!\s+type\s)(?:\s+[^'";]*?\s+from)?\s*['"]([^'"]+)['"]/g

const STATIC_IMPORT_WITH_TYPES = /(?:^|[\n;])\s*(?:import|export)(?:\s+[^'";]*?\s+from)?\s*['"]([^'"]+)['"]/g

const DYNAMIC_IMPORT = /\bimport\s*\(\s*['"]([^'"]+)['"]/g

function isFile(p) {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

function resolveFile(base) {
  // An ESM specifier names the emitted file: './a.js' is a.ts or a.tsx on disk.
  const stem = base.replace(/\.jsx?$/, '')
  const emitted = stem === base ? [] : [`${stem}.ts`, `${stem}.tsx`]
  const extensions = ['.ts', '.tsx', '.js', '.jsx']
  return [
    base,
    ...emitted,
    ...extensions.map((ext) => base + ext),
    ...extensions.map((ext) => path.join(base, `index${ext}`)),
  ].find(isFile)
}

/**
 * Imports reachable from `entries` (a path or a list) for which `matches(spec, file, { dynamic })` is
 * true, each with the import chain that reaches it (paths relative to `srcDir`). A match isn't followed.
 * Throws when an entry is missing, so a renamed file fails the check instead of shrinking it.
 *
 * Follows relative imports and those starting with a key of `aliases`, which maps a prefix to its
 * directory (`{ '@/': srcDir }`), with or without a `.js` extension. `dynamic: 'read'` also passes
 * `import('…')` with a literal specifier to `matches`; `'follow'` walks into it too. `types: true`
 * reads and follows `import type` and `export type … from`.
 */
export function findStaticImports(srcDir, entries, matches, { aliases = {}, dynamic = false, types = false } = {}) {
  const resolveLocal = (fromFile, spec) => {
    if (spec.startsWith('.')) return resolveFile(path.resolve(path.dirname(fromFile), spec))
    const prefix = Object.keys(aliases).find((alias) => spec.startsWith(alias))
    return prefix && resolveFile(path.join(aliases[prefix], spec.slice(prefix.length)))
  }
  const queue = [entries].flat()
  const missing = queue.filter((entry) => !isFile(entry))
  if (missing.length > 0) throw new Error(`Import graph entry not found: ${missing.join(', ')}`)

  const parent = new Map(queue.map((entry) => [entry, null]))
  const hits = []
  while (queue.length > 0) {
    const file = queue.shift()
    const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const found = [...src.matchAll(types ? STATIC_IMPORT_WITH_TYPES : STATIC_IMPORT)].map(([, spec]) => ({ spec, dynamic: false }))
    if (dynamic) for (const [, spec] of src.matchAll(DYNAMIC_IMPORT)) found.push({ spec, dynamic: true })
    for (const { spec, dynamic: isDynamic } of found) {
      if (matches(spec, file, { dynamic: isDynamic })) {
        hits.push({ file, spec })
        continue
      }
      if (isDynamic && dynamic !== 'follow') continue
      const next = resolveLocal(file, spec)
      if (next && !parent.has(next)) {
        parent.set(next, file)
        queue.push(next)
      }
    }
  }
  const chain = (file) => {
    const steps = []
    for (let f = file; f; f = parent.get(f)) steps.unshift(path.relative(srcDir, f))
    return steps
  }
  return { reached: parent.size, imports: hits.map(({ file, spec }) => ({ spec, chain: chain(file) })) }
}
