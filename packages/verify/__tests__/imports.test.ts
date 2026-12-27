import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('@seedprotocol/verify manifest', () => {
  it('depends on eas and the two noble packages only', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect(Object.keys(manifest.dependencies).sort()).toEqual(['@noble/curves', '@noble/hashes', '@seedprotocol/eas'])
    expect(manifest.peerDependencies).toBeUndefined()
    expect(manifest.optionalDependencies).toBeUndefined()
  })
})
