import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { testRuns, unwiredTestFiles } from '../check-tests-wired.js'

describe('unwiredTestFiles', () => {
  const runs = [
    { dir: './packages/sdk/__tests__', include: ['**/*.test.{ts,tsx}'], exclude: ['node/**'] },
    { dir: '.', include: ['packages/archive/__tests__/seed/**/*.test.ts'] },
  ]

  it('reports a file no run includes', () => {
    assert.deepEqual(
      unwiredTestFiles(
        ['packages/sdk/__tests__/a.test.ts', 'packages/archive/__tests__/seed/b.test.ts', 'packages/archive/__tests__/c.test.ts'],
        runs,
      ),
      ['packages/archive/__tests__/c.test.ts'],
    )
  })

  it('reports a file its run excludes, unless another run includes it', () => {
    const file = 'packages/sdk/__tests__/node/a.test.ts'
    assert.deepEqual(unwiredTestFiles([file], runs), [file])
    assert.deepEqual(unwiredTestFiles([file], [...runs, { dir: '.', include: ['packages/sdk/__tests__/node/*.test.ts'] }]), [])
  })

  it("keeps a run's globs inside its dir", () => {
    const file = 'packages/sdk/src/a.test.ts'
    assert.deepEqual(unwiredTestFiles([file], runs), [file])
  })
})

describe('testRuns', () => {
  it('covers only the files the real runs include', async () => {
    const unwired = [
      'packages/archive/src/new.test.ts',
      'packages/bundler-core/src/new.test.ts',
      'packages/publish/src/new.test.ts',
      'packages/publish/test-utils/new.test.ts',
      'packages/react/src/new.test.tsx',
    ]
    const wired = [
      'packages/archive/__tests__/new.test.ts',
      'packages/archive/__tests__/seed/new.test.ts',
      'packages/feed/__tests__/new.test.ts',
      'packages/react/__tests__/new.test.tsx',
      'packages/sdk/__tests__/node/new.test.ts',
    ]
    assert.deepEqual(unwiredTestFiles([...unwired, ...wired], await testRuns()), unwired)
  })
})
