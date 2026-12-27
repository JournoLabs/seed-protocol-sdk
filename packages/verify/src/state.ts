/** The one display state derived from the separate checks of a `SeedVerification`. */
import { ENCRYPTED_DETAIL } from './checks/storage.js'
import type { SeedVerification, VerifyItem } from './types.js'

export type SeedVerificationState = {
  state: 'verified' | 'outdated' | 'altered' | 'withdrawn' | 'unverifiable'
  /**
   * What decided the state, by field and check, then what wasn't confirmed: `currency` or
   * `revocation` not checked, and `encrypted content` when some wasn't compared.
   */
  reasons: string[]
}

type CheckName = 'attestations' | 'values' | 'storage' | 'currency' | 'revocation'

type Seed = { path: string; result: SeedVerification }

/** In order of precedence: the first state with a reason wins. */
const RULES: { state: SeedVerificationState['state']; status: 'failed' | 'not_checked'; checks: CheckName[] }[] = [
  { state: 'altered', status: 'failed', checks: ['values', 'storage', 'attestations'] },
  { state: 'withdrawn', status: 'failed', checks: ['revocation'] },
  { state: 'outdated', status: 'failed', checks: ['currency'] },
  { state: 'unverifiable', status: 'not_checked', checks: ['values', 'storage', 'attestations'] },
]

/** The result and every related one. A seed already above itself is read, but not followed again. */
function seedsOf(result: SeedVerification, path = '', above: ReadonlySet<string> = new Set()): Seed[] {
  const id = `${result.seedUid} ${result.versionUid}`.toLowerCase()
  const seed = { path, result }
  if (above.has(id)) return [seed]
  const under = new Set([...above, id])
  return [
    seed,
    ...Object.entries(result.related).flatMap(([key, related]) => seedsOf(related, `${path}${key}.`, under)),
  ]
}

/** A value item for an encrypted body: its detail is the marker, once per body of a list. */
const isEncrypted = (item: VerifyItem): boolean =>
  item.status === 'not_checked' &&
  item.detail !== undefined &&
  item.detail.split(ENCRYPTED_DETAIL).every((between) => between === '' || between === '; ')

/** A receipt's storage item passes for an encrypted body and says so at the end of its detail. */
const holdsEncrypted = ({ result }: Seed): boolean =>
  (result.values.items ?? []).some(isEncrypted) ||
  (result.storage.items ?? []).some((item) => item.detail?.endsWith('; encrypted content'))

function reasonFor(check: CheckName, item: VerifyItem, attester: string | undefined): string {
  const by = attester ? `, attested by ${attester}` : ''
  if (check === 'revocation') return `${item.key}: revoked (attestation ${item.uid}${by})`
  const detail = item.detail ?? ''
  if (check === 'values' && detail.startsWith('differs from attestation ')) return `${item.key}: value ${detail}${by}`
  const what = item.status === 'failed' ? `${check} check failed` : `${check} not checked`
  const uid = item.uid && !detail.includes(item.uid) ? ` (attestation ${item.uid})` : ''
  return `${item.key}: ${what}: ${detail}${uid}`
}

function reasonsFor({ path, result }: Seed, check: CheckName, status: 'failed' | 'not_checked'): string[] {
  const { status: found, detail, items = [] } = result[check]
  if (found !== status) return []
  const matching = items.filter((item) => item.status === status)
  const deciding = check === 'values' ? matching.filter((item) => !isEncrypted(item)) : matching
  if (deciding.length > 0) return deciding.map((item) => `${path}${reasonFor(check, item, result.attester)}`)
  // Only encrypted bodies weren't compared, which `storage` covers.
  return matching.length > 0 ? [] : [`${path}${check}: ${detail}`]
}

/** Checks that don't decide the state when they weren't checked, but are still reported. */
const unconfirmed = ({ path, result }: Seed): string[] =>
  (['currency', 'revocation'] as const)
    .filter((check) => result[check].status === 'not_checked')
    .map((check) => `${path}${check}: not checked; ${result[check].detail}`)

/**
 * Derives the state to show from a result and its related seeds: altered over withdrawn over
 * outdated over unverifiable over verified. `currency` or `revocation` that weren't checked don't
 * change it; the reasons say they weren't.
 */
export function seedVerificationState(result: SeedVerification): SeedVerificationState {
  const seeds = seedsOf(result)
  const notes = [...seeds.flatMap(unconfirmed), ...(seeds.some(holdsEncrypted) ? ['encrypted content'] : [])]
  for (const { state, status, checks } of RULES) {
    const reasons = seeds.flatMap((seed) => checks.flatMap((check) => reasonsFor(seed, check, status)))
    if (reasons.length > 0) return { state, reasons: [...reasons, ...notes] }
  }
  return { state: 'verified', reasons: notes }
}
