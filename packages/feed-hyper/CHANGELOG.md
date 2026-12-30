# Changelog — @seedprotocol/feed-hyper

## 0.8.7 (2026-12-30)

No user-facing changes; released at the same version as the other packages.

## 0.8.6 (2026-12-27)

No user-facing changes; released at the same version as the other packages.

## 0.8.5 (2026-12-11)

#### Breaking

- **Breaking:** Requires Node 22.12 or later. `engines.node` is `>=22.12.0`; it was `>=20.18.1`. Node 20 reached end of life in April 2026.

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

- `engines.node` is `>=20.18.1`, the range `@seedprotocol/eas` declares. It was `>=20`.

### Commits

#### Fixes

- arweave, query, feed: export ARWEAVE_GRAPHQL_TIMEOUT_MS, restore status JSDoc, Node engines follow eas (81587295)

## 0.7.12 (2026-10-27)

- The published declarations include the module declarations for corestore, hyperdrive, hyperswarm, hypercore-id-encoding and serve-drive (`dist/shims.d.ts`), so they compile without `skipLibCheck` (TS7016 before), and relative imports carry `.js` for `moduleResolution: node16` and `nodenext`.

## 0.7.11 (2026-10-24)

No user-facing changes; released at the same version as the other packages.

## 0.7.10 (2026-10-24)

### Commits

#### Fixes

- build: pin @types/bun to 1.4.3 (0dd3ed34)

## 0.7.9 (2026-10-22)

### Commits

#### Other

- feed: import query helpers directly, FeedItem type, drop unused deps (a3079128)

## 0.7.8 (2026-10-20)

No user-facing changes; released at the same version as the other packages.

## 0.7.5 (2026-10-17)

### Commits

#### Fixes

- packages: top-level types for legacy resolvers; query main -> Node build (12c51228)

#### Other

- packages: audit feed, feed-hyper, gateway-hyper, mapping, publish, query READMEs (1a5d7ee4)
- packages: add sdk README, fix root README, add homepage/bugs metadata (3d89c932)

## 0.7.1 (2026-10-10)

### Commits

#### Features

- gateway-hyper: ship seed-feed and seed-gateway bins (aca397d2)

## 0.6.10 (2026-10-04)

### Commits

#### Other

- Fixing gas estimation. v0.6.10 (d5b161a1)

## 0.6.7 (2026-10-01)

_Also covers 0.6.4, 0.6.5, 0.6.6, published from commits in this range._

### Commits

#### Other

- Final edits (687d320b)

## 0.5.1 (2026-08-29)

- `serveFeed` accepts both drive paths (`/posts/rss.xml`) and historical HTTP paths (`/posts/rss`, `/posts/atom`, `/posts/json`).

### Commits

#### Features

- add Hyperdrive publish/open/seed/serve package (690787ed)

#### Other

- feed: depend on eas and arweave instead of full sdk (eb10157f)

## 0.5.0

- Initial release: publish Seed feeds into Hyperdrive, seed via Hyperswarm, serve over localhost HTTP (`serve-drive`).
- CLI: `seed feed publish|seed|serve` (via `@seedprotocol/cli`).
- Drive layout: `/registry.json`, `/{collection}/rss.xml|atom.xml|feed.json`.
- Re-exports `DEFAULT_SEED_FEED_HYPER_KEY` from `@seedprotocol/sdk`.
