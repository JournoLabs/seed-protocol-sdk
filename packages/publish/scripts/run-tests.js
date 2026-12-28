#!/usr/bin/env node
/**
 * The package's `test` script: runs each group in TEST_GROUPS as its own `bun test` process, several
 * at a time, and exits 1 if any group fails.
 *
 * Groups need their own process because bun's `mock.module` leaks across the files of one run. Put a
 * new bun:test file in its own group; scripts/check-tests-wired.js fails when a file is in none.
 *
 * TEST_WORKERS sets how many groups run at once. Recording the account-abstraction fixture
 * (SEED_AA_STACK_RECORD=1) always runs one at a time, because every stack file rewrites the same file.
 */

import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { testWorkers } from '../../../scripts/test-workers.js'

const packageDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

export const TEST_GROUPS = [
  [
    'src/helpers/arweave.test.ts',
    'src/helpers/ensureManagedAccountReady.test.ts',
    'src/helpers/ensureEip7702ModularAccountReady.test.ts',
    'src/helpers/publishDisplayHelpers.test.ts',
    'src/services/publish/actors/seedUidHelpers.test.ts',
    'src/config.autoDeployEip7702.test.ts',
    'src/config.chain.test.ts',
    'src/helpers/repeatingAttestationError.test.ts',
    'src/helpers/repeatingAttestationError.dist.test.ts',
  ],
  ['src/services/publish/actors/createAttestationsRouting.test.ts'],
  ['src/helpers/ensureSmartWalletThenPublish.test.ts'],
  ['src/helpers/ensureManagedAccountEasConfigured.test.ts'],
  [
    'src/services/domainOwnership/domainOwnership.test.ts',
    'src/services/domainOwnership/domainOwnership.scope.test.ts',
  ],
  ['src/services/publishAuthorization/publishAuthorization.test.ts'],
  ['src/services/publishAuthorization/assessLive.test.ts'],
  ['src/services/attestInputOrder.test.ts'],
  ['src/helpers/approvedTargetsForAutomationPublish.test.ts'],
  ['src/helpers/easDirect.multiRevoke.test.ts'],
  ['src/helpers/ensureAutomationSessionKey.test.ts'],
  ['src/helpers/enrollPublishAutomation.test.ts'],
  ['src/helpers/automationExposure.test.ts'],
  [
    'src/helpers/executorModuleReadiness.test.ts',
    'src/helpers/describeRevert.test.ts',
  ],
  ['src/helpers/contracts/encodeMultiPublish.test.ts'],
  ['src/helpers/publishGas.test.ts'],
  ['src/helpers/publishSize.test.ts'],
  ['src/helpers/publishParts.test.ts'],
  ['src/helpers/fitPublishPart.test.ts'],
  ['src/helpers/multiPublishRoute.test.ts'],
  ['src/helpers/seedDelegate.test.ts'],
  ['src/helpers/assertStorageBoundToIdentity.test.ts'],
  ['src/payment.test.ts'],
  ['src/authorization.test.ts'],
  ['src/services/publish/authorizing.test.ts'],
  ['src/helpers/turbo.test.ts'],
  ['src/services/publish/helpers/uploadToTurbo.test.ts'],
  [
    'src/services/publishCost/estimatePublishCost.test.ts',
    'src/services/publishCost/uploadEstimate.test.ts',
  ],
  ['src/services/publishCost/estimatePublishCost.partCount.test.ts'],
  ['src/services/publishCost/estimatePublishCost.backReferences.test.ts'],
  ['src/services/publishCost/marketRates.test.ts'],
  [
    'src/services/publishCost/watchPublishCost.test.ts',
    'src/hooks/usePublishCostEstimate.test.tsx',
  ],
  ['src/hooks/useItemPublishStatus.test.tsx'],
  ['src/services/publishedBy/publishedBy.test.ts'],
  ['src/services/archiveAnchor/archiveAnchor.test.ts'],
  [
    'src/helpers/publishThirdwebClient.test.ts',
    'src/helpers/chainClient.secretKey.test.ts',
    'src/helpers/chainClient.receipt.test.ts',
    'src/helpers/chainClient.timeout.test.ts',
    'src/helpers/adapters/rpcTimeout.test.ts',
  ],
  ['src/helpers/adapters/thirdwebAccount.test.ts'],
  ['src/services/publishManager/publishManager.node.test.ts'],
  [
    'src/services/publishManager/publishLocks.node.test.ts',
    'src/services/publishManager/publishLocks.nodeRuntime.test.ts',
  ],
  ['src/services/publishManager/createPublish.signer.node.test.ts'],
  ['src/services/publishManager/replaceParkedPublish.node.test.ts'],
  ['src/services/publishManager/replaceParkedDuringRestore.node.test.ts'],
  ['src/services/publishManager/parkedInOtherTab.node.test.ts'],
  ['src/services/publishManager/takeover.node.test.ts'],
  ['src/services/publishManager/attestingWallet.node.test.ts'],
  ['src/react/useSeedWallet.test.tsx'],
  ['src/index.exports.test.ts'],
  ['src/services/publishManager/holdPublishItem.test.ts'],
  [
    'src/services/publishManager/actors/savePublish.test.ts',
    'src/services/publishManager/actions/requestSavePublish.test.ts',
  ],
  ['src/services/publish/helpers/ensureEasSchemas.test.ts'],
  ['src/services/publish/helpers/verifyAttestations.test.ts'],
  ['src/services/publish/actors/checking.unpublishedRelated.test.ts'],
  ['src/services/publish/actors/checking.directEas.test.ts'],
  ['src/services/publish/actors/checking.managedSender.test.ts'],
  ['src/services/publish/actors/checking.order.test.ts'],
  ['src/services/publish/actors/checking.nonceKey.test.ts'],
  ['src/services/publish/actors/checking.uploadLimits.test.ts'],
  ['src/services/publish/actors/checking.tooLarge.test.ts'],
  ['src/services/publish/actors/earlierPartUids.test.ts'],
  ['src/services/publish/actors/recordMultiPublishReceipt.test.ts'],
  ['src/services/publish/actors/sendAttested.test.ts'],
  ['src/services/publish/actors/recordDirectAttestation.test.ts'],
  [
    'src/helpers/thirdwebNonceSlot.test.ts',
    'src/helpers/pinnedNonce.test.ts',
  ],
  ['src/helpers/nonceKeyParts.test.ts'],
  ['src/helpers/hostNonceKey.test.ts'],
  ['src/helpers/pinnedNonce.seedUid.test.ts'],
  ['src/services/publish/actors/reconcileAttestations.test.ts'],
  ['src/services/publishManager/resolveAttestationAttempt.test.ts'],
  ['src/services/publishManager/settleAttestationAttempt.test.ts'],
  ['src/services/publish/giveUp.test.ts'],
  ['src/services/publish/actors/multiPublishReceipt.threePhase.test.ts'],
  ['src/services/publish/actors/createAttestations.batch.test.ts'],
  ['src/services/publish/actors/createAttestations.references.test.ts'],
  ['src/services/publish/actors/createAttestations.split.test.ts'],
  ['src/services/publish/actors/createAttestations.staleSessionKey.test.ts'],
  ['src/services/publish/actors/createAttestations.automationValue.test.ts'],
  ['src/services/publish/actors/createAttestations.tooLarge.test.ts'],
  ['src/services/publish/actors/createAttestations.managedAccountWallet.test.ts'],
  ['src/helpers/ensureWalletThenPublish.modular.test.ts'],
  ['src/services/publish/actors/createAttestationsDirectToEas.batch.test.ts'],
  ['src/services/publish/actors/createAttestationsDirectToEas.lists.test.ts'],
  ['src/services/publish/actors/createAttestationsDirectToEas.licenseOffer.test.ts'],
  ['src/services/publish/actors/createAttestations.licenseOffer.test.ts'],
  ['src/services/publish/actors/checking.sponsor.test.ts'],
  ['src/services/sponsorStatus/sponsorStatus.test.ts'],
  ['src/services/publish/actors/checking.licenseOffer.test.ts'],
  ['src/services/licenseOffer/licenseOffer.test.ts'],
  ['src/helpers/verifyPublishChain.test.ts'],
  ['src/helpers/thirdwebWallets.test.ts'],
  ['src/helpers/thirdwebPaymaster.live.test.ts'],
  ['src/helpers/thirdweb.disconnect.test.ts'],
  ['src/helpers/thirdweb.connectInApp.test.ts'],
  ['src/react/ConnectButton.test.tsx'],
  ['src/react/ConnectButton.reload.test.tsx'],
  ['src/react/endPublishSession.test.ts'],
  ['src/helpers/seedPaymaster.test.ts'],
  ['src/helpers/ensureExecutorModule.test.ts'],
  ['src/services/revoke/revokeAttestations.test.ts'],
  ['src/helpers/resolveRevokeAccount.test.ts'],
  ['src/services/publish/actors/revokeRetractedProperties.test.ts'],
  ['src/helpers/ensureModularPublishBootstrap.test.ts'],
  [
    'src/helpers/blockchain.test.ts',
    'src/helpers/retryNonceTooLow.test.ts',
    'src/helpers/seedTwin.test.ts',
  ],
  ['src/helpers/runModularExecutorPublishPrep.test.ts'],
  [
    'src/helpers/adapters/permissionlessTxSender.test.ts',
    'src/helpers/adapters/permissionlessTxSender.nonceKey.test.ts',
    'src/helpers/adapters/userOps.test.ts',
    'src/helpers/adapters/walletAdapters.test.ts',
  ],
  ['src/helpers/adapters/permissionlessTxSender.fallback.test.ts'],
  ['src/helpers/adapters/serviceUnreachable.test.ts'],
  ['src/helpers/adapters/thirdwebAccount.unreachable.test.ts'],
  ['src/blobStore/arweave.unreachable.test.ts'],
  ['src/helpers/adapters/aaSenders.stack.test.ts'],
  ['src/services/publish/splitPublish.stack.test.ts'],
  ['src/services/publish/seedDelegatePublish.stack.test.ts'],
  ['src/services/encryptionKey/encryptionKey.stack.test.ts'],
  ['src/services/encryptionKey/openEncryptionIdentity.test.ts'],
  ['src/services/pairs/pairs.stack.test.ts'],
  ['src/services/claims/claims.test.ts'],
  ['src/services/claims/claims.stack.test.ts'],
  ['test-utils/aaStack/recordedRpc.test.ts'],
  ['src/helpers/publishItem.test.ts'],
  ['src/helpers/publishWalletRegistry.test.ts'],
  [
    'src/config.uploadApiBaseUrl.test.ts',
    'src/react/PublishProvider.initOrder.test.tsx',
  ],
  ['src/services/publish/actors/uploadViaBundler.resume.test.ts'],
  ['src/services/publish/actors/createArweaveDataItems.reuse.test.ts'],
  ['src/services/publishManager/actors/restorableSnapshot.test.ts'],
  ['src/helpers/defaultDataItemSigner.test.ts'],
  ['src/blobStore/blobStore.test.ts'],
  ['src/helpers/seedSigner.signTypedData.test.ts'],
  [
    'src/services/publish/htmlPhase2.flow.test.ts',
    'src/helpers/accountCodeKind.test.ts',
  ],
  ['src/services/publish/actors/persistSeedUid.test.ts'],
]

const isStackGroup = (group) => group.some((file) => file.endsWith('.stack.test.ts'))

/** Stack files first: they take the longest, so starting one late would leave it running alone. */
export const startOrder = (groups) => [
  ...groups.filter(isStackGroup),
  ...groups.filter((group) => !isStackGroup(group)),
]

export const poolSize = (env = process.env, cores = undefined) =>
  env.SEED_AA_STACK_RECORD === '1'
    ? 1
    : testWorkers({ max: 6, spareCores: 1 }, { cores, override: env.TEST_WORKERS })

/**
 * Runs `runGroup` over the groups, `size` at a time, and returns the results in start order.
 * Every group runs, even after a failure.
 */
export async function runPool(groups, size, runGroup) {
  const results = new Array(groups.length)
  let next = 0
  const worker = async () => {
    while (next < groups.length) {
      const index = next++
      results[index] = await runGroup(groups[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, groups.length) }, worker))
  return results
}

const running = new Set()

function runBunTest(group) {
  return new Promise((resolve) => {
    const started = performance.now()
    const child = spawn('bun', ['test', ...group], { cwd: packageDir, stdio: ['ignore', 'pipe', 'pipe'] })
    running.add(child)
    const output = []
    child.stdout.on('data', (chunk) => output.push(chunk))
    child.stderr.on('data', (chunk) => output.push(chunk))
    const finish = (failure) => {
      running.delete(child)
      const seconds = ((performance.now() - started) / 1000).toFixed(1)
      const text = Buffer.concat(output).toString('utf8')
      const label = group.length === 1 ? group[0] : `${group[0]} (+${group.length - 1} more)`
      console.log(`${failure ? '✗' : '✓'} ${label} ${seconds}s`)
      resolve({ group, failure, text })
    }
    child.on('error', (error) => finish(error.message))
    child.on('close', (code, signal) => finish(code === 0 ? null : signal ? `killed by ${signal}` : `exit code ${code}`))
  })
}

/** Adds up bun's per-process summary lines (` 12 pass`, ` 1 skip`, ` 0 fail`). */
export function countTests(texts) {
  const counts = { pass: 0, skip: 0, todo: 0, fail: 0 }
  for (const text of texts) {
    for (const [, n, kind] of stripVTControlCharacters(text).matchAll(/^ *(\d+) (pass|skip|todo|fail)$/gm)) counts[kind] += Number(n)
  }
  return counts
}

async function main() {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      for (const child of running) child.kill(signal)
      process.exit(1)
    })
  }

  const size = poolSize()
  const started = performance.now()
  console.log(`${TEST_GROUPS.length} test groups, ${size} at a time`)
  const results = await runPool(startOrder(TEST_GROUPS), size, runBunTest)

  // After the run, so the output isn't mixed with other groups' lines or scrolled away by them.
  const failed = results.filter((result) => result.failure)
  for (const { group, failure, text } of failed) {
    console.error(`\n✗ bun test ${group.join(' ')} (${failure})\n\n${text}`)
  }

  const counts = countTests(results.map((result) => result.text))
  const seconds = ((performance.now() - started) / 1000).toFixed(1)
  console.log(
    `\n${counts.pass} pass, ${counts.skip} skip, ${counts.todo} todo, ${counts.fail} fail in ${results.length} groups, ${seconds}s`,
  )
  if (failed.length > 0) {
    console.error(`${failed.length} of ${results.length} groups failed:`)
    for (const { group, failure } of failed) console.error(`  bun test ${group.join(' ')} (${failure})`)
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
