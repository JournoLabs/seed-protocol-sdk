#!/usr/bin/env node
/**
 * Fails on high and critical advisories that `bun audit` reports and scripts/audit-baseline.json
 * doesn't list. GitHub's dependency graph doesn't read bun.lock, so Dependabot alerts miss
 * almost everything installed here; this check is what surfaces a new advisory.
 *
 * The baseline maps a package name to the GHSA ids accepted for it. Moderate and low advisories
 * are not checked. The check also fails when a baseline entry no longer appears, so the baseline
 * drops when a dependency is upgraded or removed. After either change, run
 *
 *   node scripts/check-audit.js --update
 *
 * and commit the baseline. `bun audit` asks the npm registry, so this needs the network, and its
 * result can change with no change to the repo when an advisory is published. It runs in
 * .github/workflows/audit.yml, not in `bun run test`.
 */

import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
export const BASELINE_PATH = path.join(rootDir, 'scripts', 'audit-baseline.json')

const CHECKED_SEVERITIES = new Set(['high', 'critical'])

/** `GHSA-xxxx-xxxx-xxxx` from an advisory URL, or the numeric id when the URL has none. */
function advisoryId(advisory) {
  const match = /GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}/i.exec(advisory.url ?? '')
  return match ? match[0] : String(advisory.id)
}

/**
 * High and critical advisories in a `bun audit --json` report, one entry per package and GHSA
 * id, sorted by package then id.
 * @param {Record<string, Array<{ id: number, url: string, title: string, severity: string, vulnerable_versions: string }>>} report
 * @returns {Array<{ package: string, id: string, severity: string, title: string, url: string, vulnerableVersions: string }>}
 */
export function checkedAdvisories(report) {
  const found = new Map()
  for (const [pkg, advisories] of Object.entries(report)) {
    for (const advisory of advisories) {
      if (!CHECKED_SEVERITIES.has(advisory.severity)) continue
      const id = advisoryId(advisory)
      found.set(`${pkg} ${id}`, {
        package: pkg,
        id,
        severity: advisory.severity,
        title: advisory.title,
        url: advisory.url,
        vulnerableVersions: advisory.vulnerable_versions,
      })
    }
  }
  return [...found.values()].sort((a, b) => a.package.localeCompare(b.package) || a.id.localeCompare(b.id))
}

/**
 * Advisories the baseline doesn't list, and baseline entries no longer reported.
 * @param {ReturnType<typeof checkedAdvisories>} advisories
 * @param {Record<string, string[]>} baseline
 * @returns {{ added: ReturnType<typeof checkedAdvisories>, gone: Array<{ package: string, id: string }> }}
 */
export function compareToBaseline(advisories, baseline) {
  const reported = new Set(advisories.map((a) => `${a.package} ${a.id}`))
  const accepted = new Set(Object.entries(baseline).flatMap(([pkg, ids]) => ids.map((id) => `${pkg} ${id}`)))
  const added = advisories.filter((a) => !accepted.has(`${a.package} ${a.id}`))
  const gone = []
  for (const [pkg, ids] of Object.entries(baseline)) {
    for (const id of ids) {
      if (!reported.has(`${pkg} ${id}`)) gone.push({ package: pkg, id })
    }
  }
  return { added, gone }
}

/**
 * Baseline for the given advisories: package name to sorted GHSA ids, packages sorted.
 * @param {ReturnType<typeof checkedAdvisories>} advisories
 * @returns {Record<string, string[]>}
 */
export function toBaseline(advisories) {
  const baseline = {}
  for (const a of advisories) (baseline[a.package] ??= []).push(a.id)
  for (const ids of Object.values(baseline)) ids.sort()
  return Object.fromEntries(Object.entries(baseline).sort(([a], [b]) => a.localeCompare(b)))
}

/**
 * Dependency paths per package from `bun audit`'s text output, which the JSON report leaves out.
 * Each package block starts with the package name, followed by `@versions` (bun 1.4) or by the
 * vulnerable range (bun 1.3), and lists one path per indented line before its advisory lines
 * (`  high: title - url`). A direct dependency's path reads `(direct dependency)`.
 * @param {string} text
 * @returns {Map<string, string[]>}
 */
export function parseDependencyPaths(text) {
  const paths = new Map()
  let current = null
  for (const line of text.replace(/\x1b\[[0-9;]*m/g, '').split('\n')) {
    if (line.trim() === '') {
      current = null
      continue
    }
    if (!line.startsWith(' ')) {
      const token = line.split(/\s+/)[0]
      const at = token.lastIndexOf('@')
      current = at > 0 ? token.slice(0, at) : /^[@a-z0-9]/.test(token) && line.includes('  ') ? token : null
      if (current && !paths.has(current)) paths.set(current, [])
      continue
    }
    if (!current) continue
    const entry = line.trim()
    if (/^(low|moderate|high|critical): /.test(entry)) continue
    // bun 1.3 lists a package once per vulnerable range, often with the same paths
    if (!paths.get(current).includes(entry)) paths.get(current).push(entry)
  }
  return paths
}

function runAudit(args) {
  const result = spawnSync('bun', ['audit', ...args], {
    cwd: rootDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error) throw result.error
  // bun audit exits 1 when it finds any advisory, so only a missing report is an error
  return result
}

function readReport() {
  const result = runAudit(['--json'])
  try {
    return JSON.parse(result.stdout)
  } catch {
    process.stderr.write(result.stdout + result.stderr)
    throw new Error(`bun audit printed no JSON report (exit ${result.status})`)
  }
}

function main() {
  const advisories = checkedAdvisories(readReport())

  if (process.argv.includes('--update')) {
    writeFileSync(BASELINE_PATH, JSON.stringify(toBaseline(advisories), null, 2) + '\n')
    console.log(`[check-audit] wrote ${path.relative(rootDir, BASELINE_PATH)}: ${advisories.length} advisories`)
    return
  }

  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
  const { added, gone } = compareToBaseline(advisories, baseline)

  if (added.length > 0) {
    const paths = parseDependencyPaths(runAudit([]).stdout)
    for (const a of added) {
      console.error(`[check-audit] ${a.severity}: ${a.package} ${a.id} (${a.vulnerableVersions})`)
      console.error(`  ${a.title}`)
      console.error(`  ${a.url}`)
      for (const p of paths.get(a.package) ?? ['(path not found; run `bun audit`)']) console.error(`  via ${p}`)
    }
    console.error(
      '[check-audit] Upgrade or remove the package. To accept the advisory instead, run ' +
        '`node scripts/check-audit.js --update` and say why in the commit message.',
    )
  }
  for (const g of gone) {
    console.error(`[check-audit] ${g.package} ${g.id} is in the baseline but no longer reported`)
  }
  if (gone.length > 0) {
    console.error('[check-audit] Lower the baseline: node scripts/check-audit.js --update')
  }
  if (added.length > 0 || gone.length > 0) process.exit(1)
  console.log(`[check-audit] at baseline: ${advisories.length} high or critical advisories accepted`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (error) {
    console.error(`[check-audit] ${error.message}`)
    process.exit(1)
  }
}
