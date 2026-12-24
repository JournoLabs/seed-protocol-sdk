import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { TEST_GROUPS, countTests, poolSize, runPool, startOrder } from '../../packages/publish/scripts/run-tests.js'

describe('publish test runner', () => {
  it('starts the stack files first and keeps every group', () => {
    const order = startOrder([['a.test.ts'], ['x.stack.test.ts'], ['b.test.ts', 'c.test.ts'], ['y.stack.test.ts']])
    assert.deepEqual(order, [['x.stack.test.ts'], ['y.stack.test.ts'], ['a.test.ts'], ['b.test.ts', 'c.test.ts']])
  })

  it('lists each file once', () => {
    const files = TEST_GROUPS.flat()
    assert.deepEqual(files.filter((file, i) => files.indexOf(file) !== i), [])
  })

  it('runs up to `size` groups at once, and all of them after a failure', async () => {
    let active = 0
    let most = 0
    const groups = Array.from({ length: 7 }, (_, i) => [`${i}.test.ts`])
    const results = await runPool(groups, 3, async (group) => {
      most = Math.max(most, ++active)
      await new Promise((resolve) => setImmediate(resolve))
      active--
      return { group, failure: group[0] === '0.test.ts' ? 'exit code 1' : null }
    })
    assert.equal(most, 3)
    assert.deepEqual(results.map((result) => result.group), groups)
    assert.equal(results.filter((result) => result.failure).length, 1)
  })

  it('sizes the pool from the cores, and records the stack fixture one group at a time', () => {
    assert.equal(poolSize({}, 10), 6)
    assert.equal(poolSize({}, 4), 3)
    assert.equal(poolSize({ TEST_WORKERS: '10' }, 4), 10)
    assert.equal(poolSize({ TEST_WORKERS: '10', SEED_AA_STACK_RECORD: '1' }, 10), 1)
  })

  it('adds up the summary lines of each bun process, colored or not', () => {
    const texts = [' 12 pass\n 1 skip\n 0 fail\n', '\u001b[32m 3 pass\u001b[0m\n\u001b[31m 2 fail\u001b[0m\n']
    assert.deepEqual(countTests(texts), { pass: 15, skip: 1, todo: 0, fail: 2 })
  })
})
