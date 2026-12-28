import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { findNodeOnlyImports } from '../check-browser-entry-graph.js'

describe('findNodeOnlyImports', () => {
  let dir
  const write = (file, text) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  const found = (entry) => findNodeOnlyImports(dir, [join(dir, entry)]).imports

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'browser-entry-graph-'))
  })
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('finds a Node built-in behind an @/ chain', () => {
    write('sdk/src/index.ts', "export { a } from '@/helpers/a'\n")
    write('sdk/src/helpers/a.ts', "import { b } from '@/helpers/b'\nexport const a = b\n")
    write('sdk/src/helpers/b/index.ts', "import { readFile } from 'node:fs/promises'\nexport const b = readFile\n")
    assert.deepEqual(found('sdk/src/index.ts'), [
      { spec: 'node:fs/promises', chain: ['sdk/src/index.ts', 'sdk/src/helpers/a.ts', 'sdk/src/helpers/b/index.ts'] },
    ])
  })

  it('follows .js and .jsx sources', () => {
    write('sdk/src/js.ts', "import './plain'\nimport './view'\n")
    write('sdk/src/plain.js', "import 'fs'\n")
    write('sdk/src/view.jsx', "import 'path'\n")
    assert.deepEqual(found('sdk/src/js.ts').map(({ spec }) => spec), ['fs', 'path'])
  })

  it('ignores import type and a dynamically imported built-in', () => {
    write('sdk/src/ok.ts', "import type { T } from '@/node'\nexport const load = async () => await import('node:fs')\n")
    write('sdk/src/node/index.ts', "import 'node:fs'\nexport type T = string\n")
    assert.deepEqual(found('sdk/src/ok.ts'), [])
  })

  it('finds undici and the /node entries in an import() too', () => {
    write(
      'eas/src/index.ts',
      "export const a = async () => await import('undici')\nexport const b = async () => await import('@seedprotocol/arweave/node')\n",
    )
    assert.deepEqual(found('eas/src/index.ts').map(({ spec }) => spec), ['undici', '@seedprotocol/arweave/node'])
  })

  it('throws when an entry is missing', () => {
    assert.throws(() => found('sdk/src/gone.ts'), /Import graph entry not found: .*gone\.ts/)
  })
})
