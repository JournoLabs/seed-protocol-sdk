# @seedprotocol/next

## 0.8.7 (2026-12-30)

#### Breaking

- **Breaking:** The `next` peer range is `^15.5.31 || >=16.5.2`. It was `^15.5.29 || >=16.4.5`, which admitted Next.js versions with five high-severity advisories, among them GHSA-4f2j-f7g9-g3gf, GHSA-rq6j-fh97-5944 and GHSA-88fg-wmqf-r2vf. Upgrade Next.js to 15.5.31 on 15, or to 16.5.2 or later.

### Commits

#### Breaking

- vite: raise peer floors past the December advisories (199ec657)

## 0.8.6 (2026-12-27)

No user-facing changes; released at the same version as the other packages.

## 0.8.5 (2026-12-11)

#### Breaking

- **Breaking:** The `next` peer range is `^15.5.29 || >=16.4.5`. It was `>=15.5.0`, which admitted Next.js versions with published advisories, among them the critical GHSA-9qr9-h5gf-34mp, GHSA-2xp9-vwfh-vxw4, GHSA-p293-qw3h-jr36 and GHSA-2464-fhr4-w9xw. Upgrade Next.js to 15.5.29 or 16.4.5 or later.
- **Breaking:** Node 20 is no longer supported; the build targets Node 22. Node 20 reached end of life in April 2026.

## 0.8.4 (2026-12-05)

### Commits

#### Fixes

- publish: recognise restored repeating errors in the built package (98cc540c)

## 0.8.3 (2026-11-23)

No user-facing changes; released at the same version as the other packages.

## 0.8.2 (2026-11-09)

No user-facing changes; released at the same version as the other packages.

## 0.8.1 (2026-11-04)

No user-facing changes; released at the same version as the other packages.

## 0.8.0 (2026-10-30)

No user-facing changes; released at the same version as the other packages.

## 0.7.13 (2026-10-29)

No user-facing changes; released at the same version as the other packages.

## 0.7.12 (2026-10-27)

- New `dir` option: the directory `withSeed` resolves the SDK and `next` from, and makes Turbopack alias paths relative to. Pass the config file's directory when Next.js runs from somewhere else (a monorepo root). It defaults to `process.cwd()`, which skipped the aliases in that case.
- The package description and README no longer name ZenFS as a requirement: it is needed only with `fsModules`. The README says to remove `--turbopack` from both the `dev` and `build` scripts on Next.js 15.

### Commits

#### Fixes

- dir option; README and description drop ZenFS as required; --turbopack in build (b64a6099)

## 0.7.11 (2026-10-24)

No user-facing changes; released at the same version as the other packages.

## 0.7.10 (2026-10-24)

### Commits

#### Fixes

- sdk: load without Iterator helpers (ZenFS 2.7.7) (f88840eb)

## 0.7.9 (2026-10-22)

No user-facing changes; released at the same version as the other packages.

## 0.7.8 (2026-10-20)

No user-facing changes; released at the same version as the other packages.

## 0.7.7 (2026-10-18)

- First release. `withSeed(nextConfig, options)` adds the config `@seedprotocol/sdk` needs in the browser under Turbopack and webpack: the SDK's Node platform and `@seedprotocol/query`'s Node entry replaced by their browser builds in server-rendering graphs, and cross-origin isolation headers through `headers()`. `fsModules` aliases `fs` specifiers to ZenFS in browser builds for apps that need it; the SDK doesn't. Supports Next.js 16, and Next.js 15.5 with webpack; warns under Next.js 15 with Turbopack, where SQLite WASM can't load.
