import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { publishedFloors, rangeFloors, vulnerableFloors } from '../check-range-floors.js'

describe('rangeFloors', () => {
  for (const [range, floors] of [
    ['^5.12.0', ['5.12.0']],
    ['~6.0.3', ['6.0.3']],
    ['>=8.3.7', ['8.3.7']],
    ['>= 8.3.7', ['8.3.7']],
    ['8.1.1', ['8.1.1']],
    ['^5', ['5.0.0']],
    ['^5.2', ['5.2.0']],
    ['^2.0.0-beta.3', ['2.0.0-beta.3']],
    ['^18 || ^19', ['18.0.0', '19.0.0']],
    ['^15.5.31 || >=16.5.2', ['15.5.31', '16.5.2']],
  ]) {
    it(`reads ${range}`, () => assert.deepEqual(rangeFloors(range), floors))
  }

  // A form it can't read must fail the check, not leave the range unchecked.
  for (const range of ['*', '', 'latest', '<3', '>3.0.0', '>=1.0.0 <2.0.0', '1.x', 'npm:other@^1.0.0', '^1.0.0 ||']) {
    it(`rejects ${JSON.stringify(range)}`, () => assert.throws(() => rangeFloors(range), /can't read the range/))
  }
})

describe('publishedFloors', () => {
  it('reads dependencies, peers and optional dependencies, and skips dev and workspace ones', () => {
    const floors = publishedFloors([
      {
        name: '@seedprotocol/a',
        dependencies: { debug: '^4.4.1', '@seedprotocol/b': 'workspace:*' },
        peerDependencies: { vite: '>=8.3.7' },
        optionalDependencies: { fsevents: '~2.3.0' },
        devDependencies: { typescript: '~6.0.3' },
      },
    ])
    assert.deepEqual(floors.map((f) => `${f.package}@${f.version}`), ['debug@4.4.1', 'fsevents@2.3.0', 'vite@8.3.7'])
  })

  it('skips private packages', () => {
    assert.deepEqual(publishedFloors([{ name: 'x', private: true, dependencies: { debug: '^4.4.1' } }]), [])
  })

  it('lists every range that shares a floor', () => {
    assert.deepEqual(
      publishedFloors([
        { name: 'a', dependencies: { debug: '^4.4.1' } },
        { name: 'b', peerDependencies: { debug: '>=4.4.1' } },
      ]),
      [{ package: 'debug', version: '4.4.1', from: ['a dependencies "^4.4.1"', 'b peerDependencies ">=4.4.1"'] }],
    )
  })

  it('names the package and dependency of a range it cannot read', () => {
    assert.throws(() => publishedFloors([{ name: 'a', peerDependencies: { vite: '*' } }]), /a peerDependencies vite.*"\*"/)
  })
})

describe('vulnerableFloors', () => {
  const advisory = (severity, id) => ({
    id: 1,
    url: `https://github.com/advisories/${id}`,
    title: 't',
    severity,
    vulnerable_versions: '>=8.3.0 <8.3.7',
  })

  it('reports the vulnerable floor and not another floor of the same package', async () => {
    const floors = publishedFloors([
      { name: 'a', peerDependencies: { vite: '>=8.3.3' } },
      { name: 'b', peerDependencies: { vite: '>=8.3.7' } },
    ])
    // Like the registry, says which package matched but not which of its versions did.
    const query = async (versions) =>
      versions.vite?.includes('8.3.3') ? { vite: [advisory('critical', 'GHSA-p4f5-76q4-ffq7')] } : {}
    const found = await vulnerableFloors(floors, query)
    assert.deepEqual(
      found.map((f) => [f.package, f.version, f.from, f.advisories.map((a) => a.id)]),
      [['vite', '8.3.3', ['a peerDependencies ">=8.3.3"'], ['GHSA-p4f5-76q4-ffq7']]],
    )
  })

  it('ignores moderate and low advisories', async () => {
    const floors = publishedFloors([{ name: 'a', dependencies: { debug: '^4.4.1' } }])
    const query = async () => ({ debug: [advisory('moderate', 'GHSA-aaaa-bbbb-cccc')] })
    assert.deepEqual(await vulnerableFloors(floors, query), [])
  })
})
