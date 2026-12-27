import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findStaticImports } from '../check-publish-core-no-thirdweb.js'
import { forbiddenVerifyImport } from '../check-verify-imports.js'

const FIXTURE = {
  'index.ts': [
    "import { a } from 'static-value'",
    "import type { B } from 'type-import'",
    "export type { C } from 'type-reexport'",
    "export type * from 'type-star'",
    "import type { D } from './types.js'",
    "export type Name = 'not-an-import'",
    "export const load = async () => await import('dynamic-value')",
    "export const lazy = async () => await import('./lazy.js')",
  ].join('\n'),
  'types.ts': "import type { E } from 'behind-type-import'\nexport type D = E\n",
  'lazy.ts': "import 'behind-dynamic-import'\n",
}

let dir
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'find-static-imports-'))
  for (const [name, source] of Object.entries(FIXTURE)) writeFileSync(join(dir, name), source)
})
after(() => rmSync(dir, { recursive: true, force: true }))

const found = (options) =>
  findStaticImports(dir, join(dir, 'index.ts'), (spec) => !spec.startsWith('.'), options)
    .imports.map(({ spec }) => spec)
    .sort()

describe('findStaticImports', () => {
  it('reads only value imports by default', () => {
    assert.deepEqual(found(), ['static-value'])
  })

  it('with dynamic, also reads and follows import()', () => {
    assert.deepEqual(found({ dynamic: true }), ['behind-dynamic-import', 'dynamic-value', 'static-value'])
  })

  it('with types, also reads and follows type imports and re-exports', () => {
    assert.deepEqual(found({ types: true }), [
      'behind-type-import',
      'static-value',
      'type-import',
      'type-reexport',
      'type-star',
    ])
  })
})

describe('forbiddenVerifyImport', () => {
  const srcDir = join('/repo', 'packages/verify/src')
  const forbidden = (spec, file = 'index.ts') => forbiddenVerifyImport(srcDir)(spec, join(srcDir, file))

  it('allows its own files, eas/lite and the noble packages', () => {
    for (const spec of ['./types.js', '@seedprotocol/eas/lite', '@noble/hashes/sha3.js', '@noble/curves/secp256k1.js']) {
      assert.equal(forbidden(spec), false, spec)
    }
    assert.equal(forbidden('../types.js', 'checks/values.ts'), false)
  })

  it('forbids other packages and relative paths that leave src', () => {
    for (const spec of ['@seedprotocol/query', '@seedprotocol/eas', '..', '../../query/src/index.js', '../src-other/a.js']) {
      assert.equal(forbidden(spec), true, spec)
    }
  })
})
