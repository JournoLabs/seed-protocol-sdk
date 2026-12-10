import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { checkedAdvisories, compareToBaseline, parseDependencyPaths, toBaseline } from '../check-audit.js'

// Trimmed from `bun audit --json` (bun 1.4.5, 2026-12-10)
const REPORT = {
  '@fastify/busboy': [
    {
      id: 1240982,
      url: 'https://github.com/advisories/GHSA-x8mw-p69m-v3mx',
      title: '@fastify/busboy vulnerable to Denial of Service via prototype-named multipart part header',
      severity: 'high',
      vulnerable_versions: '>=1.0.0 <3.2.1',
    },
    {
      id: 1241276,
      url: 'https://github.com/advisories/GHSA-gxm5-99cw-xjw9',
      title: '@fastify/busboy vulnerable to CRLF injection via multipart Content-Disposition filename and name',
      severity: 'moderate',
      vulnerable_versions: '<3.2.2',
    },
  ],
  '@opentelemetry/instrumentation-knex': [
    {
      id: 1241249,
      url: 'https://github.com/advisories/GHSA-qqmp-wf37-98f9',
      title: 'Multiple @opentelemetry/instrumentation-* packages expose database username',
      severity: 'moderate',
      vulnerable_versions: '<0.65.0',
    },
  ],
  'js-yaml': [
    {
      id: 1239001,
      url: 'https://github.com/advisories/GHSA-52cp-r559-cp3m',
      title: 'js-yaml advisory',
      severity: 'high',
      vulnerable_versions: '>=4.0.0 <4.3.0',
    },
  ],
  fastify: [
    {
      id: 1240001,
      url: 'https://github.com/advisories/GHSA-p68q-wchp-6fh7',
      title: 'fastify vulnerable to authentication bypass',
      severity: 'critical',
      vulnerable_versions: '>=4.0.0 <5.12.2',
    },
  ],
}

// Trimmed from `bun audit` text output, same run
const TEXT = `bun audit v1.4.5 (a7733435c)

@fastify/busboy@3.2.7, 2.1.1
  workspace:@seedprotocol/eas > undici > @fastify/busboy
  workspace:@seedprotocol/arweave > @graphql-codegen/cli > @whatwg-node/fetch > @whatwg-node/node-fetch > @fastify/busboy
  high: @fastify/busboy vulnerable to Denial of Service via prototype-named multipart part header (>=1.0.0 <3.2.1) - https://github.com/advisories/GHSA-x8mw-p69m-v3mx
  moderate: @fastify/busboy vulnerable to CRLF injection (<3.2.2) - https://github.com/advisories/GHSA-gxm5-99cw-xjw9

js-yaml@4.3.3, 4.2.0
  (direct dependency)
  workspace:@seedprotocol/feed > xmlbuilder2 > js-yaml
  high: js-yaml advisory (>=4.0.0 <4.3.0) - https://github.com/advisories/GHSA-52cp-r559-cp3m

68 vulnerabilities (8 low, 29 moderate, 31 high)
`

// Trimmed from bun 1.3.14's text output: a range instead of versions, `›` between packages,
// color codes, one block per vulnerable range, and update hints at the end
const TEXT_BUN_1_3 = `\x1b[1mbun audit \x1b[0m\x1b[2mv1.3.14 (0d9b296a)\x1b[0m
@opentelemetry/instrumentation-pg  <0.73.0
  workspace:@seedprotocol/publish › @pimlico/alto
  moderate: Multiple @opentelemetry/instrumentation-* packages expose database username - https://github.com/advisories/GHSA-qqmp-wf37-98f9

fastify  <5.12.1
  workspace:@seedprotocol/publish › @pimlico/alto
  high: Fastify's Content-Type header tab character allows body validation bypass - https://github.com/advisories/GHSA-jx2c-rxcm-jvmq

fastify  >=4.0.0 <5.12.2
  workspace:@seedprotocol/publish › @pimlico/alto
  high: fastify vulnerable to authentication bypass - https://github.com/advisories/GHSA-p68q-wchp-6fh7

To update all dependencies to the latest versions (including breaking changes):
  bun update --latest
`

describe('checkedAdvisories', () => {
  it('keeps high and critical advisories keyed by package and GHSA id', () => {
    assert.deepEqual(
      checkedAdvisories(REPORT).map((a) => [a.package, a.id, a.severity]),
      [
        ['@fastify/busboy', 'GHSA-x8mw-p69m-v3mx', 'high'],
        ['fastify', 'GHSA-p68q-wchp-6fh7', 'critical'],
        ['js-yaml', 'GHSA-52cp-r559-cp3m', 'high'],
      ],
    )
  })

  it('falls back to the numeric id when the URL names no GHSA', () => {
    const report = { pkg: [{ id: 42, url: 'https://example.com/42', title: 't', severity: 'high', vulnerable_versions: '*' }] }
    assert.equal(checkedAdvisories(report)[0].id, '42')
  })
})

describe('compareToBaseline', () => {
  const advisories = checkedAdvisories(REPORT)

  it('passes when the baseline lists every high and critical advisory', () => {
    assert.deepEqual(compareToBaseline(advisories, toBaseline(advisories)), { added: [], gone: [] })
  })

  it('reports an advisory the baseline does not list', () => {
    const baseline = { '@fastify/busboy': ['GHSA-x8mw-p69m-v3mx'], 'js-yaml': ['GHSA-52cp-r559-cp3m'] }
    const { added, gone } = compareToBaseline(advisories, baseline)
    assert.deepEqual(
      added.map((a) => `${a.package} ${a.id}`),
      ['fastify GHSA-p68q-wchp-6fh7'],
    )
    assert.deepEqual(gone, [])
  })

  it('matches on package and id together', () => {
    const baseline = toBaseline(advisories)
    baseline.fastify = ['GHSA-x8mw-p69m-v3mx']
    const { added, gone } = compareToBaseline(advisories, baseline)
    assert.deepEqual(
      added.map((a) => `${a.package} ${a.id}`),
      ['fastify GHSA-p68q-wchp-6fh7'],
    )
    assert.deepEqual(gone, [{ package: 'fastify', id: 'GHSA-x8mw-p69m-v3mx' }])
  })

  it('reports baseline entries that are no longer reported', () => {
    const baseline = { ...toBaseline(advisories), 'adm-zip': ['GHSA-7q85-xj36-vmfc'] }
    assert.deepEqual(compareToBaseline(advisories, baseline).gone, [{ package: 'adm-zip', id: 'GHSA-7q85-xj36-vmfc' }])
  })
})

describe('toBaseline', () => {
  it('groups ids by package', () => {
    assert.deepEqual(toBaseline(checkedAdvisories(REPORT)), {
      '@fastify/busboy': ['GHSA-x8mw-p69m-v3mx'],
      fastify: ['GHSA-p68q-wchp-6fh7'],
      'js-yaml': ['GHSA-52cp-r559-cp3m'],
    })
  })
})

describe('parseDependencyPaths', () => {
  it('reads each package block\'s paths, skipping advisory lines', () => {
    const paths = parseDependencyPaths(TEXT)
    assert.deepEqual(paths.get('@fastify/busboy'), [
      'workspace:@seedprotocol/eas > undici > @fastify/busboy',
      'workspace:@seedprotocol/arweave > @graphql-codegen/cli > @whatwg-node/fetch > @whatwg-node/node-fetch > @fastify/busboy',
    ])
    assert.deepEqual(paths.get('js-yaml'), ['(direct dependency)', 'workspace:@seedprotocol/feed > xmlbuilder2 > js-yaml'])
    assert.equal(paths.has('bun audit v1.4.5 (a7733435c)'), false)
  })

  it('reads bun 1.3 output and merges repeated blocks', () => {
    const paths = parseDependencyPaths(TEXT_BUN_1_3)
    assert.deepEqual(paths.get('fastify'), ['workspace:@seedprotocol/publish › @pimlico/alto'])
    assert.deepEqual(paths.get('@opentelemetry/instrumentation-pg'), ['workspace:@seedprotocol/publish › @pimlico/alto'])
    assert.deepEqual([...paths.keys()], ['@opentelemetry/instrumentation-pg', 'fastify'])
  })
})
