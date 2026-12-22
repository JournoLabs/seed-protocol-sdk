/**
 * How many workers a test runner starts: `max` on a dev machine, fewer on small ones (CI has 4 vCPUs).
 * TEST_WORKERS overrides it for every runner; TEST_WORKERS=1 runs one file at a time.
 */

import os from 'node:os'

/**
 * @param {{ max: number, spareCores?: number }} limits `spareCores` are left for what runs beside
 *   the workers, such as a Vite server.
 * @param {{ cores?: number, override?: string }} [machine]
 */
export function testWorkers(
  { max, spareCores = 0 },
  { cores = os.availableParallelism(), override = process.env.TEST_WORKERS } = {},
) {
  const n = Number.parseInt(override ?? '', 10)
  if (Number.isFinite(n) && n > 0) return n
  return Math.max(1, Math.min(max, cores - spareCores))
}
