import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// `@seedprotocol/licensing` loads on the first license read, not when query is imported.
// This reads the built package, so `bun run build` (or scripts/build-packages.js) must have run
// first; without a build the test skips.
const dist = new URL('../dist/', import.meta.url)

describe.skipIf(!existsSync(new URL('index.js', dist)))('the built query package', () => {
  it('imports @seedprotocol/licensing only dynamically', () => {
    const files = readdirSync(dist).filter((name) => name.endsWith('.js'))
    expect(files.length).toBeGreaterThan(0)
    const staticImport = /^\s*(?:import|export)\b[^;'"]*?\bfrom\s*["']@seedprotocol\/licensing(?:\/[^"']*)?["']|^\s*import\s*["']@seedprotocol\/licensing/m
    const offenders = files.filter((name) => staticImport.test(readFileSync(new URL(name, dist), 'utf8')))
    expect(offenders).toEqual([])
    // The licensing code is still reachable, through a dynamic import in the built license read.
    const all = files.map((name) => readFileSync(new URL(name, dist), 'utf8')).join('\n')
    expect(all).toMatch(/import\(\s*["']@seedprotocol\/licensing["']\s*\)/)
  })
})
