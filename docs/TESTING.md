# Testing

How the vitest suite is configured and how to write tests that stay fast and reliable. Run it
with `bun run test`; see `vite.config.js` for the three projects (NodeJS, browser, browser-react).

## How the suite is set up

- **Parallel workers.** `vite.config.js` runs up to 8 NodeJS workers and up to 5 workers per browser
  project. `testWorkers` (`scripts/test-workers.js`) lowers the counts on smaller machines: NodeJS
  gets at most one worker per core, and each browser project one fewer than the core count, so CI's
  4 vCPUs give 4 and 3. Each browser worker gets its own Playwright browser context (separate OPFS and localStorage), and
  each Node file runs in its own forked process with its own temp project dir, so files on different
  workers don't share storage. Files on the *same* browser worker still run one after another against
  shared OPFS.
- **Browser teardown clears the database.** `teardownTestEnvironment` (`test-utils/client-init.ts`)
  runs `cleanupTestSchemaData({ items: true })` in the browser, not just the schema-file cleanup, so
  the next file on the worker starts without this file's schemas, models, properties and items.
- **`TEST_WORKERS`** overrides the worker count of every vitest project and of the publish runner
  below. `TEST_WORKERS=1 bun run test` restores one-file-at-a-time runs, which is what you want when chasing an order-dependent failure.
- **`sequence.groupOrder`** is required: vitest refuses to run projects with different `maxWorkers`
  in the same group. NodeJS is group 0; both browser projects are group 1 and run concurrently. A new
  vitest project needs a `groupOrder` too.
- **`DEBUG` is opt-in.** Use
  `DEBUG='seedSdk:*' bun run test` when you need it.
- **Setup hooks use `SETUP_HOOK_TIMEOUT_MS` (30s)** from `test-utils/client-init.ts` in both
  `packages/sdk/__tests__` and `packages/react/__tests__`, matching `hookTimeout` in `vite.config.js`
  (all three projects). Healthy setup peaks around 9s, so a hung setup fails in 30s.
- **Workspace packages load from source.** `@seedprotocol/react`, `eas`, `arweave` and `query` are
  aliased to their `src` in every project (`workspaceSourceAliases` in `vite.config.js`). Their
  package exports point at gitignored `dist` builds, which tests would otherwise run stale. A new workspace
  package the tests import needs an alias too. If Vite logs "optimized dependencies changed.
  reloading" in a browser run, every file in flight fails to import; add the named dependencies to
  that project's `optimizeDeps.include`. Those entries resolve from the repo root, and bun keeps
  package dependencies under `packages/*/node_modules`, so a dependency that isn't hoisted also needs
  a root `devDependencies` entry (as `js-yaml` and `parse5` have). Vite logs "Failed to resolve
  dependency: …, present in client 'optimizeDeps.include'" for entries it can't resolve.

### Publish's bun tests

Most of `packages/publish`'s tests use `bun:test`. Bun's `mock.module` leaks across the files of one
run, so `packages/publish/scripts/run-tests.js` (the package's `test` script) runs each group in its
`TEST_GROUPS` as a separate `bun test` process, up to 6 at a time and at most one fewer than the
core count. The `*.stack.test.ts` files start first because they take the longest. Every group runs
even after one fails; the failed groups' full output is printed at the end, and the script exits 1.

Add a new bun:test file to `TEST_GROUPS` in its own group. To run one file:

```bash
cd packages/publish
bun test src/helpers/arweave.test.ts
```

Groups compete for cores, so don't assert tight wall-clock bounds in these tests.

### Every test file must be run

`scripts/check-tests-wired.js` fails when `bun run test` never runs a `packages/**/*.test.ts(x)` file.
A file counts as run when one of these includes it and doesn't exclude it:

- a project of the root `vite.config.js`, whose globs are in `scripts/root-test-projects.js`
- `TEST_GROUPS`
- the `vitest.config.ts` of a package in `PACKAGE_TESTS` (`scripts/test-all.js`)

A file excluded from the browser project therefore has to match the NodeJS project, and the reverse.

## Test defaults match production

A global override of a runtime default (in a setup file, a shared test config, or a branch on
`NODE_ENV`) needs a comment saying why and what production does, and at least one test that runs
on the real default. Otherwise the suite tests a configuration no user runs: a setup that set the
unload grace period to 0 hid a regression on main, and init errors that only test runs swallowed
let a broken init pass.

The overrides, and the tests on the real default:

| Override | Production | Test on the default |
| --- | --- | --- |
| Unload grace period 0 (`test-utils/noUnloadGrace.ts`) | 60 s | `helpers/entityCacheGrace.test.ts` |
| Browser `filesDir` `/app-files` (`createTestConfig`) | `.seed` | react `SeedProviderInit.test.tsx` (empty config) |
| No retries when offline (`helpers/retryWhenOnline.ts`, `NODE_ENV=test`) | on | `events/item/easSyncManager.test.ts` |
| Page without newer builtins (`test-utils/oldestBrowser.ts`) | the user's browser | every Node test, and the browser workers |

## No network in tests

Tests reach only this machine (localhost, `*.localhost` and loopback addresses). A request to any
other host fails, and so does the test that made it, even when the code under test caught the error.
A test that read from arweave.net on every run flaked whenever the gateway was slow.

- **Node:** `packages/sdk/__tests__/test-utils/noNetwork.node.ts`, a setup file of the NodeJS
  project and of every package's `vitest.config.ts`, blocks TCP connections
  (`net.Socket.prototype.connect`, which http, https, undici, `fetch` and `WebSocket` use) and
  wraps `fetch` and `WebSocket` for a message naming the URL. `packages/publish/bunfig.toml`
  preloads `noNetwork.bun.ts`, the same guard for `bun test`.
- **Browser:** `noNetwork.browser.ts`, imported by both `setup.browser.ts` files, wraps `fetch`,
  `XMLHttpRequest`, `WebSocket`, `EventSource` and `sendBeacon`. Chromium's
  `--host-resolver-rules` (set in `vite.config.js`) fails DNS for every host but localhost, which
  covers workers and `<img>` loads; those fail without a message naming them.

`packages/sdk/__tests__/test-utils/allowedTestHosts.ts` lists hosts exempt from the block, each with
the reason tests need the real service. It is empty.

To fix a blocked request, mock it at the network boundary: stub `fetch`, configure a mock client
(`MockArweaveClient`), or start a local server.

### EAS indexer

Item saves and model init look up schemas on the default EAS indexer,
`optimism-sepolia.easscan.org`, in most SDK tests. The setup files above also install
`test-utils/localEasIndexer.ts`, which answers requests to that URL inside `fetch`, in Node, bun and
the browser. `getEasEndpoint()` still returns the production default, and nothing leaves the
process. `tab.ts`, the extra page of the multi-tab test, installs it itself.

The stand-in holds `REGISTERED_SCHEMAS`, the schemas registered on Optimism Sepolia that the tests
look up (`string title`, `bytes32 image` and others), and no attestations. A `schemata` query by
`id` answers from that list, an `attestations` query gets an empty list, and any other request fails
the test that sent it. A definition that isn't in the list looks unregistered. A test that needs
other rows passes its own client to `BaseEasClient.configure({ getEasClient })`, as
`Item/saveSchemaLookups.test.ts` does. A test that needs the real indexer is a `*.live.test.ts`;
`SEED_LIVE_NETWORK_TESTS=1` turns the stand-in off for the whole run.

### Arweave tests

`ArweaveClient.local.test.ts` and `integration/ArweaveFlows.test.ts` run the real Node Arweave
client against an in-process Arweave gateway (`__tests__/test-utils/localArweave.ts`, a `node:http`
server on a free port), so it makes HTTP requests the way it would against a public gateway and
needs no network. The gateway verifies signatures on `POST /tx` and serves the routes the client
reads: data at `/<id>` and `/raw/<id>`, chunks, prices, anchors and GraphQL. The file's header
lists them. A route the client starts using needs adding there.

Use `startLocalArweave()` from that file in other tests that need an Arweave gateway, and
`pinArweaveClientTo(node)` to pin reads to it with `ARWEAVE_READ_GATEWAYS`. `postTransaction` signs,
posts and mines a transaction; it is readable once posted, and mining gives it a block in GraphQL
(`{ mine: false }` leaves it without one). `failRawRead(id, status)` makes `/raw/<id>` answer with a
gateway error.

### Account-abstraction stack tests

`packages/publish/src/helpers/adapters/aaSenders.stack.test.ts` sends UserOps through
`createManagedAccountTxSender` (EntryPoint v0.6) and `createPermissionlessTxSender` (EntryPoint
v0.8, EIP-7702), sponsored and unsponsored, against the real OP Sepolia contracts. They need
`anvil` from [Foundry](https://getfoundry.sh); CI installs v1.8.4.

`startAaStack()` (`packages/publish/test-utils/aaStack/aaStack.ts`) starts anvil forked from OP
Sepolia at a pinned block, Alto (`@pimlico/alto`) for both EntryPoints, and a test-only
`AcceptAllPaymaster` behind a local ERC-7677 service.
`packages/publish/src/services/encryptionKey/encryptionKey.stack.test.ts` uses the same stack to
register the encryption key schema and attest keys from an EOA and from a sponsored ManagedAccount
against the real SchemaRegistry and EAS predeploys. The fork's upstream is a local server that
replays `opSepoliaFork.json`, the answers OP Sepolia gave when the tests last ran against it, so
the tests need no network. Their keys and clock are fixed, because a new address or nonce key reads
state the fixture doesn't hold; replay reports such reads after the run. A test that attests also
fixes block timestamps (`anvil_setBlockTimestampInterval`), since an attestation's uid, and so the
EAS storage it writes, includes its block's time. Record again after changing the pinned block or
adding a test that reaches new state.

`rpcUrl` and `bundlerUrl` are proxies that hold a receipt request until the receipt exists (up to
5 s). viem asks for a receipt right after sending and then waits a poll interval, 1 s on OP Sepolia,
so without them nearly every send costs a second. In a test file that sends only from EOAs,
`startAaStack({ bundler: false })` starts anvil without Alto. Give an ethers `JsonRpcProvider`
`cacheTimeout: -1`: by default it reuses a nonce it read in the last 250 ms, and a send that follows
sooner fails with "nonce too low" and is retried a second later.

Recording adds to the fixture, so record only the file that changed:

```bash
cd packages/publish
SEED_AA_STACK_RECORD=1 SEED_LIVE_NETWORK_TESTS=1 bun test src/services/encryptionKey/encryptionKey.stack.test.ts
```

The six stack files share the fixture, so record them one after another. With
`SEED_AA_STACK_RECORD=1` the package's `test` script runs one group at a time whatever
`TEST_WORKERS` says.

After changing the pinned block, delete `opSepoliaFork.json` and record each file.

`AcceptAllPaymaster.sol` compiles into `acceptAllPaymaster.ts` with
`bun test-utils/aaStack/compileAcceptAllPaymaster.ts`, which needs `solc` 0.8.25 or later.

### Live network tests

Files named `*.live.test.ts` call real services and are skipped unless `SEED_LIVE_NETWORK_TESTS=1`,
which also turns the guards off, so a slow or unreachable gateway can't fail `bun run test`.
`ArweaveClient.live.test.ts` probes arweave.net, zigza.xyz and vilenarios.com, logs each one's
`/info` and known-transaction status, and runs the client against the first that serves the
transaction; status checks fall back across all three. It fails only when none of them does. With
`SEED_GATEWAY_HYPER_KEY` set, status checks ask the Hyper gateway first:

```bash
SEED_LIVE_NETWORK_TESTS=1 bunx vitest run --project NodeJS packages/sdk/__tests__/helpers/ArweaveClient/ArweaveClient.live.test.ts
```

## Writing tests that stay fast

- **Don't use fixed sleeps** (`await new Promise(r => setTimeout(r, N))`) to wait for something to
  happen. Wait for the condition instead:
  - `Item.create` resolves after its plain property values are written. To assert persistence, use
    `waitForItemPersisted(item, { title: '...' })` (`packages/react/__tests__/test-utils/persistence.ts`).
  - For "set a value, then assert", poll the assertion: `vi.waitFor(() => expect(...))` (SDK) or
    `waitFor` from Testing Library (React).
  - DB writes that follow an in-memory change (schema/model rename) are asynchronous — poll the DB
    assertion.
  - `ModelProperty` edits: `compareAndMarkDraft` awaits the DB write before the machine returns to
    idle, so waiting for idle is enough.
  - If the test tolerates the condition never arriving, use `waitUntil(cond, timeout)`
    (`packages/react/__tests__/test-utils/waitUntil.ts`, `packages/sdk/__tests__/test-utils/waitUntil.ts`).
    It returns `false` on timeout. If the test needs the condition, use
    `waitUntilOrThrow(cond, description, timeout)` from the same files, so a timeout fails the test
    instead of being ignored.
- **Use `WAIT_TIMEOUT_MS` for waits on things that should happen** (`test-utils/timeouts.ts`, 15s;
  React tests import it from `../../sdk/__tests__/test-utils/timeouts`). It's the default for
  `waitForIdle` and `waitUntilOrThrow`; pass it to xstate `waitFor`, `vi.waitFor` (whose default is
  only 1s) and Testing Library's `waitFor`. The Release workflow's GitHub runner takes ~2× as long
  as a dev machine for the suite, and 1–5s waits sized locally failed there (later 10s ones too,
  under heavy local load). A wait that never succeeds still fails before the 30s `testTimeout`,
  with its own message. Don't give a test its own timeout below that default: it only makes the
  test fail sooner on a slow machine.
- **Prove that something didn't happen with a marker, not a sleep, where the work is ordered.** The
  change feed dispatches in log order, so once a seed inserted last has reached its watcher, every
  earlier write has been dispatched (`feedCaughtUp` in `browser/db/changeFeed.test.ts`).
- **Advance a fake clock past an SDK timer** instead of waiting for it. Fake only the functions the
  timer uses (`vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })` in
  `db/liveQuery.test.ts`), so the database keeps running on real ones.
- **Don't wait for a transient state.** The write process's `success` state returns to `idle` after
  2s, so a test that waits for `success` after doing other work hangs on a slow run: the write
  already finished. Wait on something that stays put (`context.writeStatus`), or start waiting
  before triggering the work.
- **Don't wait for a state with `service.subscribe()` alone.** XState's `subscribe` doesn't replay the
  current snapshot, so if the entity is already in that state the wait never fires and sits out its
  whole fallback timeout. This cost 5s per test in `model.test.tsx`. Check the current snapshot first
  (xstate `waitFor`, or `waitUntil(() => svc.getSnapshot().value === 'idle')`).
- **Wait for an entity's idle state with `test-utils/waitForIdle.ts`** (`waitForSchemaIdle`,
  `waitForModelIdle`, `waitForItemIdle`, `waitForItemPropertyIdle`, `waitForModelPropertyIdle`;
  React tests import it from `../../sdk/__tests__/test-utils/waitForIdle`). `Item.create`
  resolves before the item's properties are attached: `waitForPropertyInstances(item, minCount)` from
  the same file waits for them and rejects if they don't arrive. Don't throw inside an
  xstate `waitFor` predicate: `waitFor` doesn't catch it, so the throw escapes as an uncaught
  exception on every later snapshot and the wait only fails on its timeout. Wait for `idle` or
  `error`, then reject after the wait, as the helper does.
- **Don't drop readiness promises.** `Model.create` / `Schema.create` / `ModelProperty.create` without
  `waitForReady: false` return a promise that rejects if the entity isn't idle in time. If you don't
  await it, a slow run turns that into an unhandled rejection that fails the whole NodeJS run.
- **Scope model lookups to the test's schema.** Model names are only unique per schema, and many test
  files reuse names (`Post`, `TestPost`, `Article`, `Author`, `Tag`, `TestModel`). A bare name can
  resolve another file's model on the same worker or throw `AmbiguousModelError`, depending on file
  order. Pass `schemaName` (or `modelFileId`) to `Item.create`, `Item.all`, `createItem`,
  `Model.getByName`, `getPropertySchema`, `ModelProperty.create`, and join raw `models` queries
  through `model_schemas`. Note that the `models` table has no schema column: `dbModel.schemaName`
  on a `models` row is always `undefined`.
- **Give each sync test file its own attestation and schema uids.** Files on one browser worker share a
  database, and cleanup keeps the built-in Seed Protocol models with their `model_uids` rows, so a
  schema uid one file records for a built-in model is still there for the next. Put a prefix for the
  file in its uids, as `runSyncFromEas.nameMatch.test.ts` does.
- **Clean up with `cleanupTestSchemaData({ items: true })`** (`packages/sdk/__tests__/test-utils/cleanupTestDb.ts`;
  React tests import it from `../../sdk/__tests__/test-utils/cleanupTestDb`). It evicts the test
  schemas' cached models, waits for writes already running, deletes every test schema with its models,
  properties and (with `items`) items by `model_file_id`, and deletes the schema files. Don't write
  per-file delete helpers: the old ones matched items by `seeds.type` (which missed them, or deleted
  other schemas' items) and several left models behind as orphans.
  If every test needs the same schema, import it once in `beforeAll` and call `cleanupTestItems()`
  per test (items only): evicting and re-importing per test makes the next import ~2s and each
  `Item.create` ~0.4s slower, because the models are rebuilt cold. Old helpers that skipped eviction
  looked faster only because they reused Model instances bound to rows they had just deleted.
- **Create items once for tests that only read them.** Group read-only tests under a `beforeAll`
  that creates the items, and give only the tests that edit, create, delete or uncache items their
  own per test (react `item.test.tsx` does this). Each `Item.create` costs ~0.4–0.8s
  locally and several times that on the CI runner.
- **React tests are unmounted for you.** `packages/react/__tests__/setup.browser.ts` calls Testing
  Library's `cleanup()` after each test. Vitest runs without `globals`, so Testing Library doesn't
  register it itself; before that was added, every tree a test rendered stayed mounted for the rest
  of the file (clearing `document.body` only detaches containers), and its hooks kept refetching
  while the next `beforeEach` deleted and re-imported the schema.
- In browser tests the page's `console.log` isn't printed; use `console.warn` for probes.
- **EAS schema lookups are cached per page / process**, including misses. A test that
  stubs the EAS client and needs a fresh lookup should call `resetSchemaUidCaches()` from
  `@seedprotocol/eas` first (as `schemaUidCache.test.ts` does).
- Fixed sleeps are fine for: delays inside polling loops and windows that assert something does *not*
  happen (no extra callbacks/emissions). Html/File/Image values don't need one: `Item.create` and
  `ItemProperty.save()` resolve after the file and its metadata are written, so a reload right after
  them sees the value.

## Large schema imports

`validation-timeout.test.ts` imports a schema with 1000 models and one with a model of 1000
properties. Each import runs about 20,000 SQLite queries, so under heavy machine load these tests
can still time out. If they fail, check machine load before looking for a regression.

## Running the Release job locally

The Release workflow's "Lint and test" job (`jobs.test` in `.github/workflows/release.yml`) runs on
every push to main. Three local checks cover its failures before a merge, from cheapest to most
faithful.

**Pre-push hook.** `.githooks/pre-push` runs `bun install --frozen-lockfile --dry-run`, which fails
when a `package.json` change isn't in `bun.lock`, then `bun run lint --quiet`, then
`scripts/check-migrations.js`, which fails when two migrations share a number or `drizzleFiles.ts`
is stale. It isn't installed by default. Turn it on per clone with:

```bash
git config core.hooksPath .githooks
```

`git push --no-verify` skips it once. Lint takes about 5s on a dev machine.

The same setting turns on `.githooks/commit-msg`, which rejects a commit message that names no
GitHub issue. Use `Refs #N` for work toward an issue and `Completes #N` on the commit that finishes
it, or a `Refs: none` line for work with no issue. On rejection it lists the open Ready and In
progress issues on the project board. `git commit --no-verify` skips it once.
`scripts/reconcile-issues.js` reads those references and moves issues along the board; it prints
what it would change unless given `--apply`.

**`bun run ci:local`** runs the job's `run:` steps in order: `bun install --frozen-lockfile`,
`playwright install chromium`, `bun run lint`, the package build, then `bun run test`. It reads the
steps from `release.yml`, so a step added there runs here too. The first failure stops the run, and
it prints each step's time at the end. `--repeat N` runs the test step N times.

**`bun run ci:local --docker`** runs the same job in a Linux container limited to 2 CPUs and 7 GB
of memory (override with `--cpus` and `--memory`). Timing races that only fail on the GitHub runner
show up here, where a 10-core Mac hides them; combine it with `--repeat N` to chase one. The image
(`scripts/ci-docker/Dockerfile`) is the `mcr.microsoft.com/playwright` image for the playwright
version in `bun.lock`, with the latest Node of the `.nvmrc` major and the workflow's
`BUN_VERSION`. The repo goes in as a copy of its tracked and untracked-but-not-ignored files, so
uncommitted changes are tested, and the container installs its own `node_modules` and builds its
own `dist`. Only Bun's download cache persists, in the `seed-ci-local-bun-cache` volume. Docker
Desktop must allow at least 2 CPUs and 7 GB.

The container runs at the host's architecture, which is arm64 on Apple Silicon, while GitHub runs
x64. A Node patch release after the image was built isn't picked up until you remove the image
(`docker image rm` the `seed-ci-local:*` tag).

[act](https://github.com/nektos/act) can run the workflow file itself:

```bash
act push -W .github/workflows/release.yml -j test --container-options "--cpus=2 --memory=7g"
```

The `-W` is needed because `pr-tests.yml` also has a job named `test`. act runs the steps in its
own runner image rather than GitHub's, and has no repository secrets. On Apple Silicon it runs
arm64 unless given `--container-architecture linux/amd64`, which emulates x64 and is much slower
than the runner. `ci:local --docker` avoids these differences for the test step, so prefer it.

## Dependency advisories

`scripts/check-audit.js` runs `bun audit` and fails on a high or critical advisory that
`scripts/audit-baseline.json` doesn't list, printing the advisory and the dependency paths that
bring the package in. It also fails when a baseline entry is no longer reported, so the baseline
shrinks when an upgrade or removal clears an advisory. Moderate and low advisories aren't checked.
GitHub's dependency graph doesn't read `bun.lock`, so Dependabot alerts miss nearly everything
installed here.

`scripts/check-range-floors.js` covers what consumers can install instead. It takes the lowest
version admitted by each `dependencies`, `peerDependencies` and `optionalDependencies` range in the
published packages, and fails when one has a high or critical advisory. Raise the range to fix it;
there is no baseline. It doesn't check versions above the floor, and it fails on a range form it
can't read, such as `*` or `>=1 <2`.

`.github/workflows/audit.yml` runs both checks on pull requests, on pushes to main that change a
`package.json` or `bun.lock`, and daily, because an advisory can be published with no change to
the repo. They aren't part of `bun run test` or the Release workflow: both query the npm
registry, so a newly published advisory would otherwise fail a landing or hold up a publish that
didn't touch dependencies. Run them after changing dependencies:

```bash
node scripts/check-audit.js
node scripts/check-range-floors.js
```

`check-audit.js --update` rewrites the baseline to every high and critical advisory reported now, which drops
stale entries and accepts new ones. Read the check's output first, and give the reason for
accepting an advisory in the commit message.
