import {
  arweaveL1FinalizeJobs,
  BaseDb,
  getArweaveUploadStatus,
  isArweaveL1AnchoringComplete,
  queryArweaveGatewayTransactionWithFallback,
} from '@seedprotocol/sdk'
import { eq } from 'drizzle-orm'
import { getPublishConfig } from '~/config'
import { resolvePublishPayment } from '~/payment'
import debug from 'debug'

const logger = debug('seedProtocol:arweaveL1Finalize:worker')

/**
 * Tracks bundler uploads until their bundle is anchored on Arweave L1, recording the L1 / bundle id
 * in `arweave_l1_finalize_jobs`. Local metadata keeps the data item id, which is what was attested
 * and what gateways serve the item under.
 */
const TICK_MS = 45_000

/**
 * Starts the follow-up: a tick now, then one every {@link TICK_MS}. Returns a function that stops
 * it, aborts the requests a tick has open and resolves once no tick will touch the database again.
 */
export function startArweaveL1FinalizeWorker(): () => Promise<void> {
  const controller = new AbortController()
  const ticks = new Set<Promise<void>>()
  const tick = () => {
    const running: Promise<void> = runArweaveL1FinalizeTick(controller.signal)
      .catch((err) => logger('tick failed', err))
      .finally(() => ticks.delete(running))
    ticks.add(running)
  }
  const intervalId = setInterval(tick, TICK_MS)
  tick()
  return async () => {
    clearInterval(intervalId)
    controller.abort()
    await Promise.all(ticks)
  }
}

async function runArweaveL1FinalizeTick(signal: AbortSignal): Promise<void> {
  let config: ReturnType<typeof getPublishConfig>
  try {
    config = getPublishConfig()
  } catch {
    return
  }

  if (!BaseDb.isAppDbReady()) return
  const db = BaseDb.getAppDb()
  if (!db) return

  const pending = await db
    .select()
    .from(arweaveL1FinalizeJobs)
    .where(eq(arweaveL1FinalizeJobs.phase, 'pending_l1'))
    .limit(25)

  if (pending.length === 0) return

  const uploadBase = config.arweaveUploadVerificationBaseUrl
  const graphqlUrl = config.arweaveGraphqlUrl
  // User-paid uploads went to Turbo; the upload API doesn't know them, so finish from GraphQL.
  const uploadedToTurbo = resolvePublishPayment(config).storage.uploadTo === 'turbo'

  for (const job of pending) {
    if (signal.aborted) return
    const dataItemId = job.dataItemId
    try {
      let l1TxId = job.l1TransactionId

      if (uploadedToTurbo) {
        const gql = await queryArweaveGatewayTransactionWithFallback(graphqlUrl, dataItemId, { signal })
        if (signal.aborted) return
        const bundled = gql?.bundledInId ?? l1TxId ?? null
        if (bundled && gql?.blockHeight != null) {
          await db
            .update(arweaveL1FinalizeJobs)
            .set({
              phase: 'confirmed',
              statusJson: JSON.stringify(gql),
              l1TransactionId: bundled,
              bundleId: bundled,
              updatedAt: Date.now(),
            })
            .where(eq(arweaveL1FinalizeJobs.id, job.id!))
        }
        continue
      }

      if (!l1TxId) {
        const gql = await queryArweaveGatewayTransactionWithFallback(graphqlUrl, dataItemId, { signal })
        if (signal.aborted) return
        const bundled = gql?.bundledInId ?? null
        if (bundled) {
          l1TxId = bundled
          await db
            .update(arweaveL1FinalizeJobs)
            .set({
              l1TransactionId: bundled,
              bundleId: bundled,
              updatedAt: Date.now(),
            })
            .where(eq(arweaveL1FinalizeJobs.id, job.id!))
        }
      }

      const status = await getArweaveUploadStatus(uploadBase, dataItemId, { signal })
      // An aborted request reads as no status, which isn't one to save.
      if (signal.aborted) return
      const statusStr = status ? JSON.stringify(status) : null

      if (status && isArweaveL1AnchoringComplete(status)) {
        const resolvedL1 =
          l1TxId ??
          status.bundleId ??
          status.turbo?.bundleId ??
          job.l1TransactionId ??
          null

        await db
          .update(arweaveL1FinalizeJobs)
          .set({
            phase: 'confirmed',
            statusJson: statusStr,
            l1TransactionId: resolvedL1 ?? job.l1TransactionId,
            bundleId: status.bundleId ?? job.bundleId,
            updatedAt: Date.now(),
          })
          .where(eq(arweaveL1FinalizeJobs.id, job.id!))
        continue
      }

      await db
        .update(arweaveL1FinalizeJobs)
        .set({
          statusJson: statusStr,
          updatedAt: Date.now(),
        })
        .where(eq(arweaveL1FinalizeJobs.id, job.id!))
    } catch (err) {
      logger('tick error for job', job.id, err)
      await db
        .update(arweaveL1FinalizeJobs)
        .set({
          errorMessage: err instanceof Error ? err.message : String(err),
          updatedAt: Date.now(),
        })
        .where(eq(arweaveL1FinalizeJobs.id, job.id!))
    }
  }
}
