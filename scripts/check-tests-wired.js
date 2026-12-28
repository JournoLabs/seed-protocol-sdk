#!/usr/bin/env node
/**
 * Fails if `bun run test` (what CI runs) never runs some test file under packages/.
 *
 * Each `*.test.ts(x)` file must match a run: a project of the root vite.config.js
 * (scripts/root-test-projects.js), publish's TEST_GROUPS (packages/publish/scripts/run-tests.js), or
 * the vitest.config.ts of a package whose `test` script scripts/test-all.js runs (PACKAGE_TESTS).
 * A run's `exclude` counts, so a file that one run excludes needs another that includes it.
 *
 * Exits 0 if every file is run; exits 1 and prints each one that isn't.
 */

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createFilter, loadConfigFromFile } from 'vite'
import { configDefaults } from 'vitest/config'
import { TEST_GROUPS } from '../packages/publish/scripts/run-tests.js'
import { ROOT_TEST_PROJECTS } from './root-test-projects.js'
import { PACKAGE_TESTS } from './test-all.js'

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

/** The `test` script of a package with its own vitest config: every file the config includes. */
const WHOLE_VITEST_RUN = /^vitest run(?: --[\w-]+(?:=\S+)?)*$/

/**
 * @typedef {{ dir: string, include: string[], exclude?: string[] }} TestRun
 *   `dir` is relative to the repo root, the globs to `dir`, as in vitest's config.
 */

/**
 * The files that no run includes.
 * @param {string[]} files paths relative to the repo root, with `/` separators
 * @param {TestRun[]} runs
 */
export function unwiredTestFiles(files, runs) {
  const matchers = runs.map(({ dir, include, exclude = [] }) => {
    const matches = createFilter(include, exclude, { resolve: false })
    return (file) => {
      const fromDir = path.posix.relative(path.posix.normalize(dir), file)
      return !fromDir.startsWith('../') && matches(fromDir)
    }
  })
  return files.filter((file) => !matchers.some((matches) => matches(file)))
}

/** The run behind the `test` script of `packages/<name>`, for a package with its own vitest config. */
async function packageRun(name) {
  const dir = `packages/${name}`
  const { scripts } = JSON.parse(readFileSync(path.join(rootDir, dir, 'package.json'), 'utf8'))
  if (!WHOLE_VITEST_RUN.test(scripts?.test ?? '')) {
    throw new Error(`${dir}'s test script isn't a whole \`vitest run\`, so this check can't tell which files it runs: ${scripts?.test}`)
  }
  const configFile = path.join(rootDir, dir, 'vitest.config.ts')
  const loaded = await loadConfigFromFile({ command: 'serve', mode: 'test' }, configFile, path.join(rootDir, dir), 'error')
  const { include = configDefaults.include, exclude = configDefaults.exclude } = loaded.config.test ?? {}
  return { dir, include, exclude }
}

/** Every run of `bun run test` that runs test files under packages/. */
export async function testRuns() {
  const packages = PACKAGE_TESTS.map((name) => name.replace('@seedprotocol/', '')).filter((name) => name !== 'publish')
  return [
    ...Object.values(ROOT_TEST_PROJECTS),
    { dir: 'packages/publish', include: TEST_GROUPS.flat() },
    ...(await Promise.all(packages.map(packageRun))),
  ]
}

function* walkTestFiles(dir) {
  for (const entry of readdirSync(path.join(rootDir, dir), { withFileTypes: true })) {
    const file = `${dir}/${entry.name}`
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'dist') yield* walkTestFiles(file)
    } else if (/\.test\.tsx?$/.test(entry.name)) {
      yield file
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = [...walkTestFiles('packages')]
  const unwired = unwiredTestFiles(files, await testRuns())
  for (const file of unwired) console.error(`[check-tests-wired] \`bun run test\` never runs ${file}`)
  if (unwired.length > 0) {
    console.error(
      'Add a bun:test file to TEST_GROUPS (packages/publish/scripts/run-tests.js). For a vitest file, change ' +
        'scripts/root-test-projects.js, or add its package to PACKAGE_TESTS (scripts/test-all.js).',
    )
    process.exit(1)
  }
  console.log(`[check-tests-wired] OK — ${files.length} test files`)
}
