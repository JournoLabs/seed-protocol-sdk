import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { testWorkers } from '../test-workers.js'

describe('testWorkers', () => {
  it('uses the maximum when the machine has the cores', () => {
    assert.equal(testWorkers({ max: 8 }, { cores: 10, override: undefined }), 8)
    assert.equal(testWorkers({ max: 5, spareCores: 1 }, { cores: 10, override: undefined }), 5)
  })

  it('scales down with the core count, to no fewer than one', () => {
    assert.equal(testWorkers({ max: 8 }, { cores: 4, override: undefined }), 4)
    assert.equal(testWorkers({ max: 5, spareCores: 1 }, { cores: 4, override: undefined }), 3)
    assert.equal(testWorkers({ max: 5, spareCores: 1 }, { cores: 1, override: undefined }), 1)
  })

  it('takes a positive override over both, and ignores anything else', () => {
    assert.equal(testWorkers({ max: 5 }, { cores: 4, override: '12' }), 12)
    assert.equal(testWorkers({ max: 5 }, { cores: 10, override: '1' }), 1)
    for (const override of ['', '0', '-2', 'many']) {
      assert.equal(testWorkers({ max: 5 }, { cores: 10, override }), 5)
    }
  })
})
