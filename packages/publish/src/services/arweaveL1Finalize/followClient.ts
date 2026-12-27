import { beforeDbClose, client, whenLeaderTab } from '@seedprotocol/sdk'
import debug from 'debug'

const logger = debug('seedProtocol:arweaveL1Finalize:followClient')

/** One client run, from ready to stop. */
type Run = { stopped: boolean; stopWorker?: () => Promise<void> }

let following = false
let run: Run | undefined
let cancelNextStart: (() => void) | undefined

/**
 * Runs the L1 finalize worker while the client does: it starts once the client is ready and this tab
 * leads (it polls every 45 s, so one tab is enough; docs/MULTI_TAB.md), stops with the client, and
 * starts again with the next `client.init`. Calls after the first do nothing.
 */
export function runArweaveL1FinalizeWithClient(): void {
  if (following) return
  following = true
  beforeDbClose(stop)
  cancelNextStart = client.onReady(start)
}

function start(): void {
  const current: Run = { stopped: false }
  run = current
  void startWhenLeading(current).catch((err) => logger('starting the worker failed', err))
}

async function startWhenLeading(current: Run): Promise<void> {
  // Still waiting after a stop, this resolves when the tab leads again, in a later run.
  await whenLeaderTab()
  if (current.stopped) return
  // The worker imports ~/config, which imports this file.
  const { startArweaveL1FinalizeWorker } = await import('./worker')
  if (current.stopped) return
  current.stopWorker = startArweaveL1FinalizeWorker()
}

async function stop(): Promise<void> {
  const current = run
  run = undefined
  // A client stopped before it was ready leaves the last registration waiting.
  cancelNextStart?.()
  cancelNextStart = client.onReady(start)
  if (!current) return
  current.stopped = true
  await current.stopWorker?.()
}
