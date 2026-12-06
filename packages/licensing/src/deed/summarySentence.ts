import type { SeedLicenseTerms } from '../terms'
import { assertLocale } from './renderDeed'
import { deriveRules } from './rules'

/**
 * One sentence that says what others may do, built from the same rules as the deed. It says
 * "republish" only when the rules grant sharing. What the rules don't cover decides the ending:
 * - a duty, prohibition or end-of-term block left uncovered (`youMust`, `youCannot`,
 *   `whenTimeRunsOut`) ends it with "Other conditions apply." and drops "with no conditions";
 * - only an uncovered permission (`youCan`), with or without uncovered `creatorPromises`, ends it
 *   with "The license text grants other rights too.";
 * - only uncovered `creatorPromises` ends it with "The license text has other terms.";
 * - nothing uncovered adds no ending.
 */
export function summarySentence(terms: SeedLicenseTerms, options: { locale: 'en' }): string {
  assertLocale(options.locale)
  const { rules, uncovered } = deriveRules(terms)
  const has = (rule: (typeof rules)[number]) => rules.includes(rule)
  const conditionsUncovered = uncovered.some((s) => s === 'youMust' || s === 'youCannot' || s === 'whenTimeRunsOut')
  const tail = conditionsUncovered
    ? ' Other conditions apply.'
    : uncovered.includes('youCan')
      ? ' The license text grants other rights too.'
      : uncovered.includes('creatorPromises')
        ? ' The license text has other terms.'
        : ''

  if (has('permission-required')) return `Others need permission to republish this.${tail}`
  if (has('no-conditions') && has('use-any-purpose') && !conditionsUncovered) {
    return `Anyone may use it for any purpose, with no conditions.${tail}`
  }

  // "Republish" claims distribution of the work itself, so it needs the share rule. Terms granting
  // other actions only get a sentence that claims nothing beyond the license text.
  const verb = has('adapt')
    ? has('share')
      ? 'republish and adapt it'
      : 'adapt it'
    : has('share')
      ? has('no-derivatives')
        ? 'republish it unchanged'
        : 'republish it'
      : has('use-any-purpose')
        ? 'use it for any purpose'
        : undefined
  if (verb === undefined) return `Others may do only what the license text allows.${tail}`
  const parts = [
    verb,
    has('commercial-use') ? ', including commercially,' : '',
    has('attribution') ? ' with credit' : '',
    has('share-alike') ? ', if they share adaptations under the same license' : '',
    has('noncommercial') ? ', but not commercially' : '',
  ]
  return `Anyone may ${parts.join('').replace(/,$/, '')}.${tail}`
}
