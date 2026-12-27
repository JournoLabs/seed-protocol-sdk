import { describe, expect, it } from 'vitest'

import { seedVerificationState } from '../src/index.js'
import type { SeedVerification, VerifyCheck, VerifyItem } from '../src/types.js'

const ATTESTER = `0x${'a'.repeat(40)}`
const passed: VerifyCheck = { status: 'passed', detail: 'ok' }
const failed = (...items: VerifyItem[]): VerifyCheck => ({ status: 'failed', detail: 'bad', items })
const skipped = (...items: VerifyItem[]): VerifyCheck => ({ status: 'not_checked', detail: 'gateway timed out', items })
const differs: VerifyItem = { key: 'title', status: 'failed', uid: '0x1', detail: 'differs from attestation 0x1' }
const revoked: VerifyItem = { key: 'title', status: 'failed', uid: '0x1', detail: 'revoked' }
const envelope = 'encrypted; the stored envelope was checked'
const encrypted: VerifyItem = { key: 'body', status: 'not_checked', uid: '0x2', detail: envelope }
const outdated = { status: 'failed' as const, detail: 'a newer Version exists: 0x9' }

const result = (over: Partial<SeedVerification> = {}): SeedVerification => ({
  seedUid: '0x5eed',
  versionUid: '0x7e',
  chainId: 11155420,
  asOf: 1,
  attester: ATTESTER,
  attestations: passed,
  values: passed,
  storage: passed,
  currency: passed,
  revocation: passed,
  related: {},
  ...over,
})

const stateOf = (over: Partial<SeedVerification>) => seedVerificationState(result(over)).state

describe('seedVerificationState', () => {
  it('is verified when every check passed', () => {
    expect(seedVerificationState(result())).toEqual({ state: 'verified', reasons: [] })
  })

  it('is outdated when currency failed, and says why', () => {
    expect(seedVerificationState(result({ currency: outdated }))).toEqual({
      state: 'outdated',
      reasons: ['currency: a newer Version exists: 0x9'],
    })
  })

  it('names the field, the check, the attestation and the attester of a changed value', () => {
    expect(seedVerificationState(result({ values: failed(differs) }))).toEqual({
      state: 'altered',
      reasons: [`title: value differs from attestation 0x1, attested by ${ATTESTER}`],
    })
  })

  it.each(['values', 'storage', 'attestations'] as const)('is altered when %s failed', (check) => {
    const item: VerifyItem = { key: 'title', status: 'failed', uid: '0x1', detail: 'wrong' }
    expect(seedVerificationState(result({ [check]: failed(item) }))).toEqual({
      state: 'altered',
      reasons: [`title: ${check} check failed: wrong (attestation 0x1)`],
    })
  })

  it('is withdrawn when revocation failed', () => {
    expect(seedVerificationState(result({ revocation: failed(revoked) }))).toEqual({
      state: 'withdrawn',
      reasons: [`title: revoked (attestation 0x1, attested by ${ATTESTER})`],
    })
  })

  it.each(['values', 'storage', 'attestations'] as const)('is unverifiable when %s was not checked', (check) => {
    expect(seedVerificationState(result({ [check]: skipped() }))).toEqual({
      state: 'unverifiable',
      reasons: [`${check}: gateway timed out`],
    })
  })

  it('stays verified when only currency and revocation were not checked, and says so', () => {
    const author = result({ seedUid: '0xa', revocation: skipped() })
    expect(seedVerificationState(result({ currency: skipped(), related: { author } }))).toEqual({
      state: 'verified',
      reasons: ['currency: not checked; gateway timed out', 'author.revocation: not checked; gateway timed out'],
    })
  })

  it('takes altered over withdrawn, outdated and unverifiable', () => {
    const values = failed(differs)
    expect(stateOf({ values, revocation: failed(revoked) })).toBe('altered')
    expect(stateOf({ values, currency: outdated })).toBe('altered')
    expect(stateOf({ values, storage: skipped() })).toBe('altered')
  })

  it('takes withdrawn over outdated and unverifiable', () => {
    const revocation = failed(revoked)
    expect(stateOf({ revocation, currency: outdated })).toBe('withdrawn')
    expect(stateOf({ revocation, storage: skipped() })).toBe('withdrawn')
  })

  it('takes outdated over unverifiable', () => {
    expect(stateOf({ currency: outdated, storage: skipped() })).toBe('outdated')
  })

  it('is altered when a related seed of a related seed is altered, naming the path', () => {
    const avatar = result({ values: failed(differs) })
    const author = result({ seedUid: '0xa', related: { avatar } })
    const state = seedVerificationState(result({ related: { author } }))
    expect(state.state).toBe('altered')
    expect(state.reasons).toEqual([`author.avatar.title: value differs from attestation 0x1, attested by ${ATTESTER}`])
  })

  it('stops at a seed that relates back to one above it, after reading its own checks', () => {
    const root = result()
    const back = result({ values: failed(differs) })
    const author = result({ seedUid: '0xa', related: { post: back } })
    root.related = { author }
    back.related = { author }
    expect(seedVerificationState(root).state).toBe('altered')
    expect(seedVerificationState(root).reasons).toHaveLength(1)
  })

  it('is verified with encrypted content that could not be compared', () => {
    const passedTitle: VerifyItem = { key: 'title', status: 'passed' }
    expect(seedVerificationState(result({ values: { ...passed, items: [passedTitle, encrypted] } }))).toEqual({
      state: 'verified',
      reasons: ['encrypted content'],
    })
  })

  it('is verified when encrypted content is the only value', () => {
    const list: VerifyItem = { ...encrypted, key: 'pages', detail: `${envelope}; ${envelope}` }
    expect(seedVerificationState(result({ values: skipped(encrypted, list) }))).toEqual({
      state: 'verified',
      reasons: ['encrypted content'],
    })
  })

  it('is unverifiable when something beside encrypted content was not checked', () => {
    const other: VerifyItem = { key: 'authors', status: 'not_checked', detail: `${envelope}; objects were skipped` }
    expect(seedVerificationState(result({ values: skipped(encrypted, other) }))).toEqual({
      state: 'unverifiable',
      reasons: [`authors: values not checked: ${other.detail}`, 'encrypted content'],
    })
  })

  it('does not take an empty detail for encrypted content', () => {
    const item: VerifyItem = { key: 'body', status: 'not_checked', detail: '' }
    expect(stateOf({ values: skipped(item) })).toBe('unverifiable')
  })

  it('reports encrypted content a receipt claims', () => {
    const item: VerifyItem = { key: 'body', status: 'passed', detail: 'the stored bytes match; encrypted content' }
    expect(seedVerificationState(result({ storage: { ...passed, items: [item] } }))).toEqual({
      state: 'verified',
      reasons: ['encrypted content'],
    })
  })
})
