# @seedprotocol/vite

## 0.8.7 (2026-12-30)

#### Breaking

- **Breaking:** The `vite` peer range is `>=8.3.7`. It was `>=8.3.3`, which admitted Vite versions with the critical GHSA-p4f5-76q4-ffq7: remote code execution through a network-exposed dev server. Upgrade Vite to 8.3.7 or later.

#### Fixes

- `vite-plugin-node-polyfills` is `^0.28.0`. It was `^0.27.0`. The new version normalizes trailing slashes in polyfill imports, a fix for Vite 8.

### Commits

#### Breaking

- next: raise peer floors past the December advisories (199ec657)

## 0.8.6 (2026-12-27)

### Commits

#### Other

- sdk: remove @seedprotocol/sdk/vite and its CommonJS build (90d2a2fc)

## 0.8.5 (2026-12-11)

#### Breaking

- **Breaking:** The `vite` peer range is `>=8.3.3`. It was `>=8.0.0`, which admitted Vite versions with published advisories, among them the high-severity GHSA-587h-7wmj-h5pm, GHSA-v2wj-q39q-566r and GHSA-p9ff-h696-f583. Upgrade Vite to 8.3.3 or later.
- **Breaking:** Node 20 is no longer supported; the build targets Node 22. Node 20 reached end of life in April 2026.

#### Fixes

- The RDF sidecar check's ids warning appears when any sidecar term is stale and the schema file leaves out ids, and reads "a term is stale". It appeared only when every term was stale.

### Commits

#### Fixes

- rdf: derivedIdsMismatch is true when any term is stale (2dd4fb50)

#### Other

- ADR 0040 is Accepted and in the index table; vite and rdf versions move together (46c92839)

## 0.8.4 (2026-12-05)

- The RDF sidecar check warns when the installed `@seedprotocol/rdf` is older than `@seedprotocol/vite`, and names the version to update to. An older rdf printed the "not a schema with no id" warning for a schema file without ids, with nothing pointing at the version.
- The check goes on to the next `node_modules/@seedprotocol/rdf` above the root, and then to the resolver, when the nearest one has no usable `exports` or `main` or a `package.json` that doesn't parse. It stopped there and warned that rdf wasn't installed.
- With an `@seedprotocol/rdf` that reports it, the check warns that the SDK may have stored other ids when the schema file leaves out ids and every term in the sidecar is stale.

### Commits

#### Fixes

- publish: recognise restored repeating errors in the built package (98cc540c)
- read vite's own version through require so the built package finds it (651e84ac)
- flag an older rdf, and keep looking past a partial rdf install (38d0ef54)

## 0.8.3 (2026-11-23)

- The RDF sidecar check finds `@seedprotocol/rdf` installed while the dev server runs on Node 24.21. It looks for `node_modules/@seedprotocol/rdf` at or above the root on disk and imports its entry by file URL; Node 24.21's resolver kept failing a lookup that failed once in the process. Layouts without `node_modules` (Yarn PnP) still go through the resolver.
- The check reads a schema file without ids against the ids the SDK derives from its names, given an `@seedprotocol/rdf` with that change. It warned that the sidecar was for another schema.

### Commits

#### Fixes

- rdf: schema files without ids, rdf found after install, zero refs, exit 3 (d446e29e)

## 0.8.2 (2026-11-09)

- **Breaking:** the RDF sidecar check defaults to `seed.schema.json` and `seed.schema.context.jsonld`, the names `seed-rdf` now defaults to. They were `seedSchema.json` and `seedSchema.context.jsonld`. Rename the files or set `rdfSidecar: { schema }`.
- The RDF sidecar check runs again when the app's `package.json` changes while `@seedprotocol/rdf` is missing, so installing rdf with the dev server running checks the sidecar. It used to wait for the next edit to the schema or the sidecar.

### Commits

#### Breaking

- archive, arweave, rdf: archive /seed entry, bag format 2, raw reads, rdf defaults (ce7c0ca8)

#### Fixes

- release: refuse a publish that keeps workspace: ranges; rdf sidecar check after install (6d4fc3ba)

## 0.8.1 (2026-11-04)

- The dev server checks an RDF sidecar (`seedSchema.context.jsonld`) against `seedSchema.json` at startup and when either changes, and warns about stale terms and an out-of-date `@context`. It runs only when the sidecar exists and the app has `@seedprotocol/rdf`; `rdfSidecar` sets the paths, or `false` turns it off.

### Commits

#### Features

- warn on a stale RDF sidecar in dev (f76d3775)

#### Other

- rdf: SHACL, sidecar tooling and the dev check (4651475e)

## 0.8.0 (2026-10-30)

No user-facing changes; released at the same version as the other packages.

## 0.7.13 (2026-10-29)

- `seedVitePlugin`'s doc comment is back on it in `dist/index.d.ts`. Since 0.7.12 it sat on the `KNOWN_OPTIONS` constant, so editors showed no description for the plugin.

### Commits

#### Fixes

- seedVitePlugin's doc comment sits on the function again (96b01666)

## 0.7.12 (2026-10-27)

- `@zenfs/core` (`^2.7.7`) and `@zenfs/dom` (`^1.2.14`) are declared optional peers, the versions the SDK installs. `peerDependenciesMeta` marked them optional with no `peerDependencies` entry, which npm ignores and pnpm reads as optional peers of any version.
- **Breaking:** `seedVitePlugin` throws on an option it doesn't take. `autoInit`, which was removed, says so; a misspelt option names the ones it takes. Both were ignored silently.
- `includeNodePolyfills: true` also polyfills `timers` (`timers-browserify`), so `@seedprotocol/mapping`'s `rssXmlToSources` (through `rss-parser`) builds for the browser.
- `debug: true` skips chunks made only of Seed packages' modules when it reports Node globals. `Buffer` in the SDK's drizzle chunk and `process.cwd` in its Node paths drowned the app's own hits. A chunk that mixes app and Seed code is still scanned.

### Commits

#### Breaking

- reject unknown options (autoInit), polyfill timers, debug skips Seed chunks (e35c61e0)

#### Fixes

- declare @zenfs/core and @zenfs/dom as optional peers (c50cd214)

## 0.7.11 (2026-10-24)

No user-facing changes; released at the same version as the other packages.

## 0.7.10 (2026-10-24)

### Commits

#### Fixes

- build: pin @types/bun to 1.4.3 (0dd3ed34)

## 0.7.9 (2026-10-22)

No user-facing changes; released at the same version as the other packages.

## 0.7.8 (2026-10-20)

No user-facing changes; released at the same version as the other packages.

## 0.7.6 (2026-10-17)

- **Breaking: `seedVitePlugin()` defaults cut to what the SDK needs.** By default it now sets cross-origin isolation headers, `worker.format: 'es'`, `optimizeDeps.rolldownOptions.output.strictExecutionOrder: true` (drizzle-orm's dev pre-bundle failed with `Cannot read properties of undefined (reading 'Symbol')` when the app imports `@seedprotocol/sdk/drizzle`), and, for Seed packages linked from outside the app, `resolve.dedupe` and `server.fs.allow`. [VITE_RENDERER.md](VITE_RENDERER.md) lists what each setting is for and how that was tested, plus upgrade steps.
  - `includeNodePolyfills` defaults to `false`. It now also covers the `global` / `process` defines and `index.html` shims and the `stream` stub.
  - `fsModules` defaults to `[]`: no `fs` → ZenFS aliases.
  - `autoInit` is removed.
  - The plugin no longer sets `optimizeDeps.include` / `exclude`, interop aliases (`debug`, `arweave`, `eventemitter3`, `nanoid-dictionary`, ZenFS entry files), `build.commonjsOptions` or a `better-sqlite3` external, and no longer rewrites FileManager's `path-browserify` import. Its `optimizeDeps.exclude` list broke `vite dev` under pnpm.
  - The Node-globals build warning only runs with `debug: true`.
- `resolve.dedupe` only lists packages the app root resolves, and `server.fs.allow` finds sqlocal and SQLite WASM in pnpm and bun stores.
- No longer depends on `debug`.

### Commits

#### Breaking

- cut seedVitePlugin defaults to what the SDK needs (5312b28d)
- sdk: make @seedprotocol/vite an optional peer (cc594f7e)

#### Features

- next: add @seedprotocol/next with withSeed (bc640fa8)

#### Fixes

- run dev pre-bundle chunks in order (985df2a0)

#### Other

- document the new defaults and what each setting is for (3a304d7f)

## 0.7.5 (2026-10-17)

### Commits

#### Fixes

- packages: top-level types for legacy resolvers; query main -> Node build (12c51228)

#### Other

- packages: add READMEs for react, vite, arweave, eas (baf86652)
- packages: add sdk README, fix root README, add homepage/bugs metadata (3d89c932)

## 0.7.4 (2026-10-15)

- COOP/COEP/CORP values you set in `server.headers` or `preview.headers` now win over the plugin's isolation headers (they were replaced). `preview` keeps inheriting `server.headers` when you set no preview headers.
- No more "Both `rollupOptions` and `rolldownOptions` were specified" warning: the build `config()` hook returns only its own additions, so your `build.rollupOptions` / `rolldownOptions` and `commonjsOptions` pass through untouched (arrays were also being duplicated).
- The bare Node-globals build warning now reports only free references, using a parse and scope analysis. `typeof` checks, guarded uses and locally declared names (such as the process polyfill's own `var process`) no longer trigger it, so a default app builds without it. Adds a `@rollup/pluginutils` dependency.
- Docs: `autoInit` and VITE_RENDERER.md no longer tell apps to configure ZenFS (`client.init()` mounts OPFS); `fsModules` is documented as replacing the default list.

### Commits

#### Fixes

- polyfill-resolve stops re-returning every alias (2b4ff514)
- config hook stops echoing the user's resolve options (336559bf)
- scan bundles for free Node-global references only (7d00c897)
- build config() returns only its additions (ecb797ed)
- user COOP/COEP/CORP headers win over the plugin's (172286ce)
- query: throw when clients are registered on another copy of eas/arweave (aec6c2e7)

#### Other

- autoInit and fsModules describe what the plugin does (824e2564)

## 0.7.1 (2026-10-10)

- Fix dev server on Vite ≥ 8.2 with `includeNodePolyfills`: vite-plugin-node-polyfills' optimizer banner was registered twice, so every prebundled `.vite/deps` chunk declared `__buffer_polyfill` (and `__global_polyfill`, `__process_polyfill`) twice and failed to parse. Config hooks now return only their own additions instead of echoing existing `optimizeDeps` options back (Vite concatenates arrays), which also stops user `include`/`exclude` entries and optimizer plugins from being duplicated. The post-transform banner dedupe workaround is removed.
- The optimizer `global` define now resolves to `globalThis` with node polyfills on (it was overridden to `global`).
- `viem`, `isows`, `kerium`, `utilium`, `memium` and `readable-stream` are prebundled only when the app root can resolve them, so apps that don't depend on them directly (e.g. with a linked SDK, or without `@seedprotocol/publish`) no longer get `Failed to resolve dependency` warnings.

### Commits

#### Fixes

- gate zenfs helper includes on app-root resolution (55531e55)
- register the node-polyfills optimizer banner once (25496b00)

## 0.6.10 (2026-10-04)

### Commits

#### Other

- Fixing gas estimation. v0.6.10 (d5b161a1)

## 0.6.7 (2026-10-01)

_Also covers 0.6.4, 0.6.5, 0.6.6, published from commits in this range._

### Commits

#### Other

- Final edits (687d320b)
- Fixing Vite plugin bugs (59fad217)
- Keep Node builtins and CJS keccak off the Seed browser graph. (3bc60ae1)
- Stop treating a failed client init as ready. (b32df5e7)

## 0.5.1 (2026-08-29)

### Commits

#### Features

- extract @seedprotocol/vite bundler plugin package (60c87aed)

#### Other

- replace setPlatformClass with instance + static facade (0bca44b7)

## 0.5.0

- Initial publish: extracted from `@seedprotocol/sdk/vite`.
