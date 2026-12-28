/**
 * Which test files each project of the root vite.config.js runs. vite.config.js passes these to vitest,
 * and check-tests-wired.js reads them to find test files no run includes. Globs are relative to `dir`,
 * which is relative to the repo root.
 */
export const ROOT_TEST_PROJECTS = {
  browser: {
    dir: './packages/sdk/__tests__',
    include: [
      '**/*.test.{ts,tsx}',
    ],
    exclude: [
      'dist/**',
      'packages/sdk/src/node/**',
      'node/**',
      'scripts/**',
      'db/**',
      'services/**',
      'Schema/schema-models-integration.test.ts', // Node-only (reads/writes schema files with fs); runs in NodeJS
      'imports/**',
      'fromCallbackActors.test.ts',
      'validation-timeout.test.ts',
      'commonjs-compatibility.test.ts',
      'client/schemaFileInit.test.ts',
      'helpers/easDirect.test.ts',
      'feed/**',
      // Node-only: writes bags to disk and runs bagit.py; runs in NodeJS
      'archive/**',
      // Starts a local Arweave gateway (node:http); Node only
      'helpers/ArweaveClient/ArweaveClient.local.test.ts',
      'integration/ArweaveFlows.test.ts',
      // Mocks global Worker; run as a Node unit test only
      'browser/db/createSqlocalDrizzle.test.ts',
      // Every test in these is skipped when `window` exists; they run in NodeJS
      'Item/booleanPublishEncoding.test.ts',
      'Item/exactSchemaDefinitionPublish.test.ts',
      'Item/listRelationPublishName.test.ts',
      'Item/numberPublishEncoding.test.ts',
      'ItemProperty/currentPropertyRowPaths.test.ts',
      'ItemProperty/encryptedFileValue.test.ts',
      'ItemProperty/missingFileValue.test.ts',
      'ItemProperty/nodeStorageSave.test.ts',
      'ItemProperty/storageValueSaves.test.ts',
      'Model/findByModelTypeNameMatch.test.ts',
      'ModelProperty/setterRenameKeepsValues.test.ts',
      'Schema/draftSaveConflictCheck.test.ts',
      'Schema/schemaFileValidationRules.test.ts',
      'events/item/runSyncFromEas.clears.test.ts',
      'events/item/runSyncFromEas.unfilledReferences.test.ts',
      'events/item/runSyncFromEas.valueTypes.test.ts',
      'helpers/ArweaveClient/ArweaveClient.live.test.ts',
      'helpers/ArweaveClient/ArweaveClient.test.ts',
      'helpers/fileDownloader.test.ts',
      'helpers/filesDownloadWorker.test.ts',
      'helpers/imageResizeWorker.test.ts',
      'helpers/localDbChain.test.ts',
      'helpers/schemaApply.test.ts',
      'integration/eas.live.test.ts',
    ],
  },
  browserReact: {
    dir: './packages/react/__tests__',
    include: [
      '**/*.test.{ts,tsx}',
    ],
    exclude: [
      'dist/**',
    ],
  },
  node: {
    dir: '.',
    include: [
      'packages/sdk/__tests__/**/*.test.ts',
      'packages/feed/__tests__/**/*.test.ts',
      'packages/mapping/__tests__/**/*.test.ts',
      // The archive tests that export from the SDK; the rest run in the archive package.
      'packages/archive/__tests__/seed/**/*.test.ts',
      // Other publish tests use bun:test and run via `bun run --filter @seedprotocol/publish test`.
      'packages/publish/src/services/publish/actors/createArweaveDataItemsPhase2.test.ts',
      'packages/publish/src/services/publish/actors/createArweaveDataItems.private.test.ts',
      'packages/publish/src/services/publish/helpers/getPublishUploadData.test.ts',
      'packages/publish/src/services/publish/helpers/ensureEasSchemas.savedRowSchemaUid.test.ts',
      'packages/publish/src/services/publish/helpers/ensureEasSchemas.attestedOnly.test.ts',
      'packages/publish/src/services/publish/helpers/ensureEasSchemas.renamedModel.test.ts',
      'packages/publish/src/services/publish/helpers/ensureEasSchemas.forModels.test.ts',
      'packages/publish/src/services/publish/splitPublish.restart.test.ts',
      'packages/publish/src/services/arweaveL1Finalize/followClient.clientStop.test.ts',
      'packages/publish/src/services/publishManager/actors/savePublish.clientStop.test.ts',
      'packages/publish/src/services/publishManager/stopDuringRestore.test.ts',
      'packages/react/__tests__/**/*.node.test.tsx',
    ],
    exclude: [
      '**/node_modules/**',
      'dist/**',

      // Browser-only: SQL-tag liveQuery isn't supported by the Node stub. Runs in the `browser` project.
      'packages/sdk/__tests__/browser/db/Db.test.ts',
      // Browser-only: needs real OPFS and Workers. Runs in the `browser` project.
      'packages/sdk/__tests__/browser/helpers/opfsLockedMount.test.ts',
      'packages/sdk/__tests__/browser/helpers/opfsOverwrite.test.ts',
      'packages/sdk/__tests__/browser/db/concurrentPrepareDb.test.ts',
      'packages/sdk/__tests__/browser/db/firstOpen.test.ts',
      'packages/sdk/__tests__/browser/db/minimumUpgradeVersion.test.ts',
      'packages/sdk/__tests__/browser/db/notPersistent.test.ts',
      'packages/sdk/__tests__/browser/db/nestedWorkerShim.test.ts',
      'packages/sdk/__tests__/browser/db/opfsHandleHeld.test.ts',
      'packages/sdk/__tests__/browser/helpers/tabCoordinator.test.ts',
      'packages/sdk/__tests__/browser/helpers/publishLockMessages.test.ts',
      // Browser-only: covers setupTestEnvironment's browser path (shared OPFS database).
      'packages/sdk/__tests__/browser/setupTestEnvironment.test.ts',
      'packages/sdk/__tests__/browser/helpers/tabEvents.test.ts',
      'packages/sdk/__tests__/browser/multiTab.e2e.test.ts',
      'packages/sdk/__tests__/browser/resetLocalData.test.ts',
      // Browser-only: wraps the sqlite-proxy driver; Node's better-sqlite3 session has no async client.
      'packages/sdk/__tests__/browser/db/insertConflicts.test.ts',
      'packages/sdk/__tests__/browser/db/importSingleWrite.test.ts',
      'packages/sdk/__tests__/browser/db/freshInitSingleWrite.test.ts',
      'packages/sdk/__tests__/browser/db/loadNoPropertyRewrite.test.ts',
      // The browser's copy of db/read/getPublishPayload.test.ts, which covers Node.
      'packages/sdk/__tests__/browser/db/read/getPublishPayload.test.ts',
      // Every test in these is skipped without `window`; they run in the `browser` project
      'packages/sdk/__tests__/Item/liveQueryTeardown.test.ts',
      'packages/sdk/__tests__/ItemProperty/liveQueryTeardown.test.ts',
      'packages/sdk/__tests__/Model/liveQueryTeardown.test.ts',
      'packages/sdk/__tests__/Schema/liveQueryTeardown.test.ts',
      'packages/sdk/__tests__/browser/db/changeFeed.test.ts',
      'packages/sdk/__tests__/browser/helpers/teardownRemovesTestData.test.ts',
    ],
  },
}
