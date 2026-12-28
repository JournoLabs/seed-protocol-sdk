# @seedprotocol/query

[![npm](https://img.shields.io/npm/v/@seedprotocol/query.svg)](https://www.npmjs.com/package/@seedprotocol/query)

Canonical **Seed JSON** reads from remote EAS or a registered local SQLite/files adapter (Seed → Version → property attestations). Part of [Seed Protocol](https://seedprotocol.io); works standalone or alongside [`@seedprotocol/sdk`](https://www.npmjs.com/package/@seedprotocol/sdk).

Feed generation (`@seedprotocol/feed`) uses this package to assemble items; RSS/Atom/JSON Feed formatting and **HTTP / serialized content** caching stay in feed.

SDK EAS sync (`client.syncFromEas()`) persists the same EAS graph into SQLite using shared **`parseEasPropertyMetadata`**, **`parseEasRelationPropertyName`**, and **`pickLatestPropertyAttestationsByRefAndSchema`** — one definition of property decode/canonicalization for reads and sync writes.

## Scope

- `getSeed(seedUid)` — one seed’s canonical JSON envelope, optional **changelog**, at its latest version or a pinned one
- `getSeeds(seedUids)` — many seeds of any schemas in one set of requests, keyed by UID
- `queryBySchema(schemaName, { limit, skip })` — paginated collection (latest-only)
- `queryBySchemaForMonth` — calendar-month listing in UTC (used by feed archives)
- Resolve mode: **latest Version** (or a pinned one), then newest property attestation per `(version, schemaId)`
- **`source: 'local' | 'remote' | 'auto'`** — pluggable backends (default `'remote'`)
- **Shared collection + item cache** for **remote** reads (memory → disk)
- `@seedprotocol/query/ens` — ENS contenthash, the `io.seedprotocol.publication` text record and attester names ([docs/ENS.md](../../docs/ENS.md))

### Published vs authoring

| Need | Use |
|------|-----|
| Published / canonical Seed JSON | `getSeed` / `queryBySchema` / SDK `getPublishedSeedRecord` |
| Drafts, edits, liveQuery, publish | SDK `Item` (`Item.find` / `Item.all`, local-head) |
| Populate local DB from EAS | SDK `client.syncFromEas()` (shared parse + pickLatest) |

The Query API conversion (remote assemble → cache → changelog → local source → sync consolidation) is **complete**. Optional follow-ons (HTTP JSON routes, `auto` freshness TTL) are outside this package’s core read surface.

## Installation

```bash
npm install @seedprotocol/query
```

No peer dependencies. The package root resolves to a browser build under the `browser` condition and to a Node build (with the on-disk `FileCache`) otherwise; `@seedprotocol/query/node` exposes the Node-only init and `FileCache` explicitly.

## Usage

```ts
import {
  initializeQueryPlatform,
  getSeed,
  queryBySchema,
} from '@seedprotocol/query'

await initializeQueryPlatform({ arweaveDomain: 'arweave.net' })

const one = await getSeed('0x...')
console.log(JSON.stringify(one?.data, null, 2))

const { items, limit, skip, listed, etag } = await queryBySchema('post', {
  limit: 20,
  skip: 0,
})
// Every page, to the end
for (let skip = 0; ; skip += 20) {
  const page = await queryBySchema('post', { limit: 20, skip })
  // ...page.items
  if (page.listed < 20) break
}

// Seeds whose UID starts with a prefix (e.g. the 8-hex-digit trunc in a URL), newest first
const { items: matches } = await queryBySchema('post', { uidPrefix: 'fd8c50ca', limit: 16 })

// Seeds attested by one of these addresses, newest first
const { items: owned } = await queryBySchema('publication', {
  attesters: ['0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', walletAddress],
  limit: 100,
})
```

`limit` and `skip` count listed Seeds. A Seed with no Version from its attester is listed and then left out, so a page can be shorter than `limit`, even empty, with more after it. `listed` is how many Seeds the listing returned for the page: fewer than `limit` means the listing has ended.

`uidPrefix` takes at least 4 hex digits, with or without `0x`, in any case (it is lowercased: EAS matches UIDs case-sensitively); anything else returns no items. It filters like a schema listing (schema name, not revoked, seeds whose versions were all revoked left out) in one EAS request, or a `LIKE` on the local source. It never reads or writes the collection cache; matched items are written through to the item cache. `normalizeUidPrefix` is exported for callers that want the same validation.

`attesters` keeps seeds whose Seed attestation (`SeedRecord.attester`) was made by one of the addresses, in any case, with or without `0x`. It applies before `limit` and `skip`, so a page holds that many of those attesters' seeds: on the remote source it is an `attester: { in: [...] }` condition in the EAS request, with each address checksummed (EAS compares attesters case-sensitively in checksummed form). Entries that aren't 20-byte hex addresses are ignored; an empty list, or one with no address in it, returns no items without a request. It combines with `uidPrefix`, and like it never reads or writes the collection cache; matched items are written through to the item cache. `normalizeAttesters` is exported.

`SeedRecord` shape:

```ts
{
  seedUid: string
  schemaName: string
  attester?: string
  timeCreated: number
  versionUid: string
  data: Record<string, unknown>  // canonical property map + relations
  readAt?: number  // when it was read from EAS; absent for local-source records
}
```

Options on every API: `relations` (default `'expand'`), `hydrateStorage` (default `true`), `cache` (default: follow env; pass `false` to bypass), `source` (default `'remote'`).

With `hydrateStorage`, a storage field whose body no read gateway returned keeps its Arweave transaction URL, and the record's `unreadStorage` names it (a List's name for one of its elements). `unreadStorage` is absent when every body was read, so a host can tell an unread body from a value that is a URL without matching the field.

`relations` sets how relation properties come back. `'expand'` resolves Html/File relations to Arweave URLs and nests other related seeds as objects. `'uids'` leaves every relation as a seed UID and fetches no related seeds, so a listing makes three indexer requests (seeds, versions, properties) instead of up to seven; `hydrateStorage` still reads the requested seeds' own storage fields.

A relation is a `bytes32` or `bytes32[]` property (an attestation with no type counts when its name ends in `_id` or `_ids`); a `string external_id` is not one and keeps its name. In every mode a relation is returned under its schema key, worked out from its EAS name: `author_id` becomes `author`, and a list's `author_identity_ids` becomes `authors`. A list's EAS name is the singular key plus the related model plus `Ids`, which keeps neither where the key ends and the model starts nor whether the key was plural. Without your schema, query takes the first word and makes it plural: `co_author_identity_ids` comes back as `cos`, `featured_portfolio_clip_ids` as `featureds`. Pass your schema file's models to get the keys the schema has:

```ts
import schema from './schema.json'

await initializeQueryPlatform({ models: schema.models })
// co_author_identity_ids → coAuthors (and co_authors), featured_portfolio_clip_ids → featured
```

Query reads each List property's `ref` (or the older `items.model`) and works out the EAS name the SDK publishes it under. `models` and `properties` can be objects keyed by name or arrays with a `name` on each entry. The models stay set until `initializeQueryPlatform({ models })` sets others, `{ models: null }` clears them, or `teardownQueryPlatform()`; `setQueryModels(models)` does the same. Lists of models it wasn't given keep the first-word rule. The models are part of the cache key, so records cached without them aren't read with them.

### Renamed models

A Seed published before its model was renamed stays under the old name on EAS. With models that have `previousNames`, as schema files do, `queryBySchema` and `queryBySchemaForMonth` list the model's seeds under all its names, whichever of them you ask for, in one page order. A record's `schemaName` is the name its Seed is attested under, so one listing can hold both `author` and `writer`. Lists are read under any name their related model had; when a Version has two, the newest is used.

## Many seeds (`getSeeds`)

```ts
const clips = await getSeeds(clipUids, { hydrateStorage: false })
// Map<string, SeedRecord>, keyed by each UID as given, in order
```

Seeds may be of different schemas; each record's `schemaName` is its own. Seeds that aren't found, are revoked, or lack their pinned version are left out of the map. UIDs are read lowercase and deduplicated in any case; the map keeps the first spelling of each.

The seeds not in the cache are assembled together, so the number of indexer requests doesn't grow with the number of seeds: seeds, versions and properties, then the same for related seeds, plus storage bodies when `hydrateStorage` is on. Cached seeds are checked for changes in one request. Records share the item cache with `getSeed` under the same options. With `source: 'auto'`, seeds the local source doesn't have are read from remote. `include` and `changelog` work as for `getSeed` (see [Changelog](#changelog)).

## One version (`versionUid`, `asOf`)

```ts
// The version a clip pins, as it was when the clip was made
const post = await getSeed(postUid, { versionUid: pinnedVersionUid, asOf: clip.timeCreated })

// Several, in one call
const posts = await getSeeds(postUids, {
  pins: new Map([[postUid, { versionUid: pinnedVersionUid, asOf: clip.timeCreated }]]),
})
```

`versionUid` names one of the seed's live versions by its attester; it returns null (or no map entry) when the seed has no such version. A `patch` publish adds property attestations to the seed's current version instead of making a new one, so a version uid alone shows later patches to that version. `asOf` (unix seconds) leaves out attestations made after it, so the read shows the version as it was then; with `asOf` alone, the seed's newest version created by then is read. Relations, storage and attester filtering work as for the latest version, and related seeds are assembled at their latest version. With `include: 'data+changelog'`, `data` is the pinned version and the changelog still covers every version. See [ADR 0011](../../docs/adr/0011-reading-a-seed-at-a-version.md).

## Receipts (`seedReceipt`, `seedReceipts`)

```ts
const record = await getSeed('0x...')
const result = await seedReceipt(record!)
// { receipt, leftOut } or { receipt: null, reason }
```

A receipt names the attestations and stored bodies behind what a page shows, for a reader to check with `@seedprotocol/verify`. It is read from EAS at `options.asOf`, else the record's `readAt`. See [Verification receipts](../../docs/VERIFICATION.md).

## Publications (`getInclusions`, `getStaff`, `pendingFor`)

Which posts are in a publication, and who is on its staff, are attestation pairs: each side attests its own half, and the pair counts only while both agree ([docs/PUBLISHING.md](../../docs/PUBLISHING.md#inclusion-and-staff-halves) covers the schemas and the write helpers). These reads apply the pair rules, so every Seed client lists the same posts and staff.

```ts
const inclusions = await getInclusions([publicationUid])
// Map<publicationUid, { postUid, versionUid, pinTime, ownerHalfUid, authorHalfUid, pin }[]>
const rows = inclusions.get(publicationUid)!
const posts = await getSeeds(rows.map((row) => row.postUid), {
  pins: new Map(rows.map((row) => [row.postUid, row.pin])),
})

await inclusionsForPosts([postUid]) // Map<postUid, { publicationUid, versionUid, pinTime }[]>
await getStaff([publicationUid]) // Map<publicationUid, identityUid[]>
await mastheadsForIdentity(identityUid) // publicationUid[]
```

An Inclusion of post S in publication P is live when, with A the newest author half (by S's seed attester) and O the newest owner half (by P's seed attester), each taken whether revoked or not:

1. neither A nor O is revoked;
2. one's `refUID` is the other's uid;
3. no owner half linked to A is revoked, so revoking an old owner half that A answered ends the Inclusion;
4. O's `version` is a live Version of S, by S's attester, created by O's `timeCreated`.

`pin` is `{ versionUid: O.version, asOf: O.timeCreated }`, the post as it was when the owner pinned it (ADR 0011). Staff for identity I in P is live when the newest owner half and the newest person half (by I's seed attester) are both unrevoked and the person half's `refUID` is the owner half. "Newest" means the latest `timeCreated`, then the greater uid.

Only halves by those two attesters count. A half by anyone else is ignored even when its `refUID` points at a real half, and a pair whose two seeds share an attester is skipped: a publication's own posts and identities need no pair, and the app merges them in. A revoked or missing seed has no pairs. Halves are found by schema and by attester or `recipient`, so a half whose `recipient` isn't the other side's seed attester is not seen; the write helpers in `@seedprotocol/publish` always set it. Results are keyed by the uids as given, newest pin (or newest agreement, for Staff) first; a value that isn't a 32-byte uid gets an empty list.

### Waiting halves (`pendingFor`)

```ts
await pendingFor({ publicationUids: [publicationUid] }) // offers to the publication
await pendingFor({ attester }) // offers and asks waiting on this attester's answer
// PendingHalf[]: { kind, half, uid, schemaUid, attester, recipient, timeCreated, publicationUid,
//   postUid and versionUid (Inclusion) or identityUid (Staff) }
```

A first half has a zero `refUID`: an author half offering a post, or an owner half asking a post's author or a person. It waits until a half of the same schema by the other side's seed attester references it. That answer counts whether or not it was later revoked, so a half doesn't wait again after a Remove or a Leave; a new offer or ask after that is a new first half. Revoked halves, halves not by their own side's seed attester, halves whose `recipient` isn't the other side's seed attester, same-attester pairs and halves naming a revoked or missing seed are left out. With both filters, a half must match both. Newest first. A call with neither filter throws a `TypeError`; an attester that isn't an address, or no valid publication uid, returns `[]`.

The reads always go to EAS (there is no local source for halves). Each one is a request for the seeds, one for the halves, one for the other side's seeds and, for Inclusions, one for the posts' Versions. With the cache on, an answer is cached per uid in memory and checked before reuse: a new or revoked half by or addressed to the seed's attester, a new or revoked Version of a listed post, or a listed seed revoked, reads it again. Pass `{ cache: false }` to skip the cache. See [ADR 0037](../../docs/adr/0037-pair-rules-live-in-query.md).

## Claims (`getClaims`, `claimsByIdentity`)

A stand-in is an identity seed a publication's owner attests for someone without an identity yet; that person later claims it with an Ask and a Claim ([docs/PUBLISHING.md](../../docs/PUBLISHING.md#claims-of-stand-ins) covers the schemas and the write helpers). Posts keep naming the stand-in, so hosts read the claim when they show an author.

```typescript
import { claimsByIdentity, getClaims } from '@seedprotocol/query'

await getClaims([standInUid]) // Map<standInUid, { identityUid, claimUid, askUid, timeCreated }>
await claimsByIdentity(identityUid) // standInUid[], newest claim first
```

A Claim is live when:

1. it isn't revoked;
2. its Ask isn't revoked and is by the stand-in seed's attester;
3. its `key_signature` recovers to the Ask's `key` over `claimKeyDigest({ askUid, identityUid, attester })`, as an EIP-191 personal message;
4. its attester attested the identity it names, and that identity seed is live;
5. it is the first Claim on its Ask that passes 3, revoked or not, so a link works for one wallet, once (a Claim without the key's signature can't use up a link);
6. it is the newest Claim on the stand-in that passes 1–5.

A Claim whose `refUID` is the stand-in itself, by the stand-in seed's attester, needs no Ask or signature (`askUid` is `null`): the owner claiming a stand-in for an identity of their own. It is live under rules 1, 4 and 6. "First" means the earliest `timeCreated`, then the smaller uid; "newest" the latest `timeCreated`, then the greater uid. A claim is read as it stands now, whichever Version of a post names the stand-in.

`getClaims` is keyed by the uids as given and has no entry for a stand-in without a live claim, or one that is revoked, missing or not a 32-byte uid. `claimsByIdentity` lists the stand-ins whose live claim names the identity, so a host can list posts that name either uid. Reading claims needs viem, an optional peer of this package, to recover signatures.

The reads always go to EAS: `getClaims` reads the stand-ins, their Asks, the Claims on those, and the claimed identities; `claimsByIdentity` first reads the Claims by the identity's attester. With the cache on, answers are cached per uid in memory and checked before reuse: a new Ask on the stand-in, a new Claim on it or its Asks, a new or revoked Claim by the identity's attester, or any of those attestations or seeds revoked, reads it again. Pass `{ cache: false }` to skip the cache. See [ADR 0037](../../docs/adr/0037-pair-rules-live-in-query.md).

## Source (`local` / `remote` / `auto`)

| `source` | Behavior |
|----------|----------|
| `'remote'` (default) | EAS GraphQL + Arweave hydrate; uses query CacheManager when enabled |
| `'local'` | Requires `registerLocalQuerySource(...)` (SDK registers on client init). Published SQLite snapshot only — not drafts |
| `'auto'` | Prefer registered local when the seed/collection resolves; otherwise remote. No sync refresh / freshness TTL |

```ts
import {
  registerLocalQuerySource,
  getSeed,
  type QueryDataSource,
} from '@seedprotocol/query'

// SDK apps: Client.init registers automatically via registerSeedQueryLocalSource().
// Or register a custom adapter:
registerLocalQuerySource(myLocalSource)

const local = await getSeed('0x...', { source: 'local' })
const either = await getSeed('0x...', { source: 'auto' })
```

Unresolved `source: 'local'` without a registered adapter throws. Local / resolved-local `auto` **bypasses** the query disk/memory cache (SQLite is the store).

An item deleted on this device (`Item.destroy()`) is left out of local `queryBySchema` and `queryBySchemaForMonth` results. Its published record still stands, so `getSeed`, `getSeeds` and `getSeedAttestations` return it from the local source by uid, and seeds that relate to it still expand it. With `'auto'`, a listing with no local results is read from EAS, which knows nothing of local deletes: when every local match was deleted, the listing returns those items again.

From `@seedprotocol/sdk`:

```ts
import { getPublishedSeedRecord } from '@seedprotocol/sdk'

const published = await getPublishedSeedRecord('0x...', { source: 'local' })
```

Authoring UIs keep using `Item` / liveQuery for drafts; published JSON snapshots use query + `source`.

## Changelog

```ts
const withHistory = await getSeed('0x...', {
  include: 'data+changelog', // 'data' | 'data+changelog' | 'changelog'
  changelog: {
    granularity: 'version', // or 'property'
    since: 1700000000,      // optional unix seconds
    limit: 20,              // optional; keeps newest N after since
  },
})
// withHistory.changelog?: ChangelogEntry[]
```

- **`include: 'data'`** (default) — same as before; no `changelog` field.
- **`include: 'data+changelog'`** — latest assembled `data` (expand/hydrate apply) plus history.
- **`include: 'changelog'`** — envelope + `changelog`; `data` is `{}`.
- **Version granularity** (default) — consecutive flat Version snapshots with `before` / `after` / `changedKeys`.
- **Property granularity** — one entry per property attestation change (`previousValue` / `nextValue`).
- Historical snapshots are **flat** (no relation expand / Arweave hydrate). Collections stay latest-only.
- Works for `source: 'local'` when versions + attested metadata exist in the DB.
- **`getSeeds`** takes the same `include` and `changelog`. Every seed's changelog is built from one request for the properties of all their live Versions, so a read of 40 seeds with `include: 'changelog'` is three requests: seeds, versions, properties. `since` and `limit` filter each seed's entries after that read; they don't shorten it, because a property entry's `previousValue` comes from an older attestation. A pin applies to `data`, and the changelog covers every Version. With `include: 'changelog'`, a seed whose Versions are all revoked is left out, and `getSeed` returns null for it.
- A cached changelog is read again when any of the seed's live Versions changes, including ones `since` left out.

## Caching

Controlled by the same env vars as feed content cache (ops compatibility):

| Variable | Default | Notes |
|----------|---------|--------|
| `CACHE_ENABLED` | on in prod; **off** when `NODE_ENV=development` | Set `true`/`false` to force |
| `CACHE_TTL` | `3600` | Seconds from an entry's last full assembly until it is rebuilt from scratch |
| `CACHE_MAX_AGE` | `0` | Seconds after a collection was last checked during which `queryBySchema` returns it with no request; per call, `maxAge` |
| `CACHE_DIR` | `./cache` | Collections: `collections/{schema}.{opts}.json`; items: `items/{seedUid}-{opts}.json` |

Behavior:

- **Change checks** — every cache hit asks EAS, in one request, for attestations created or revoked since the entry was last checked that touch what it was built from: the seed, its head Version, and the seeds it relates to (and their head Versions). New Versions, property edits on the same Version (the default `patch` publish), and revocations are all seen. Only changed seeds are assembled again; a cached seed that was revoked drops out. The TTL is a backstop for anything a check can't see (e.g. relations of related seeds).
- **Collection cache** — only for **remote** `queryBySchema` with `skip === 0`, per schema and options fingerprint. Each hit fetches the seed list (shows new and revoked seeds) and, in the same round, checks every cached seed for changes; then it assembles only new or changed ones.
- **`maxAge`** — off by default. With `maxAge: 60` (or `CACHE_MAX_AGE=60`), a collection checked less than 60 seconds ago in this process is returned with no request, so new, changed and revoked seeds show up to 60 seconds late. The time is kept in memory per schema, options and `limit`.
- **Item cache** — keyed by `seedUid` + options fingerprint (`relations` / `hydrateStorage` / `include` / changelog filters / `versionUid` / `asOf`). Default latest-only key is `e8-h1`; `relations` maps to `e8` (`'expand'`) and `e9` (`'uids'`). Filled by remote `getSeed` and `getSeeds` and write-through from collection/month queries; a `getSeed` or `getSeeds` hit is checked for changes first.
- **ETags** — from content, so they change with any edit (not only a new `versionUid`).
- **Arweave bodies** — cached in memory by transaction id (their content never changes), whether or not the query cache is enabled. A body no read gateway returned isn't cached: the field keeps its transaction URL and the record lists it in `unreadStorage`. Every later cache hit, item or collection, fetches those bodies again, and the entry is updated once one is read. Within `maxAge`, a collection comes back without that retry.
- **Read-only results** — records from a cached read are the cache's own objects, shared with every later caller, so `SeedRecord` is typed read-only (`data: SeedData`, `changelog: readonly ChangelogEntry[]`). Outside `NODE_ENV=production`, records are also deep-frozen as they enter the memory cache (stored, or loaded from disk), so a write throws a `TypeError` instead of silently changing what later callers see and leaving the ETag stale. Production skips the freeze. Copy before changing anything, nested values included (copy-on-write, as feed's `applyFeedDefaultsDeep` does). `queryBySchema`'s `items` array is the caller's own. Set `freezeRecords` on the cache config to override.
- **`cache: false`** — skip all cache reads/writes for that call.
- **`skip > 0`** — no collection cache; still write-through items when cache is enabled.
- **Pair reads** — `getInclusions`, `inclusionsForPosts`, `getStaff`, `mastheadsForIdentity` and `pendingFor` answers are cached in memory only, per uid (per filter for `pendingFor`), and checked like items; the change check also asks for Inclusion and Staff halves by or addressed to the seed's attester, since a new offer references nothing cached. `getClaims` and `claimsByIdentity` are cached the same way.
- **Local source** — no query CacheManager (SQLite is authoritative).
- Refresh lock — concurrent remote `queryBySchema` calls for the same schema, options and `limit` share one in-flight refresh.

Feed still owns serialized RSS/Atom/JSON bodies, HTTP `ETag` / 304, and image-metadata probing.

## Init

Call `initializeQueryPlatform()` once, or rely on `getSeed` / `getSeeds` / `queryBySchema` which initialize automatically.

Init only fills in what is missing. EAS and Arweave clients that are already registered, such as SeedClient's in a page or process running the SDK, are used as they are, along with the SDK's chain and Arweave gateway. So query can run beside SeedClient without replacing its clients.

- **EAS:** registers the default fetch-based EAS and query clients (`ensureEasPlatform()` from `@seedprotocol/eas`) when none are registered.
- **Arweave:** with no Arweave client registered, the Node entry registers the Node client. The browser entry only sets the read gateway, because query only needs the host. It never loads `@seedprotocol/eas/node` or `@seedprotocol/arweave/node`.
- **`arweaveDomain`:** when passed, it always sets the gateway host.
- **One copy of each package:** if the clients were registered on another copy of `@seedprotocol/eas` or `@seedprotocol/arweave`, for example a second install or a separate Vite pre-bundle, every query call throws `DuplicateEasModuleError` or `DuplicateArweaveModuleError`. It doesn't quietly use other clients and another chain. To fix it, install every `@seedprotocol/*` package at the same version and only once (`npm ls @seedprotocol/eas`). With Vite, `seedVitePlugin` pre-bundles eas, arweave and query together.

`source: 'remote'` (the default) always reads EAS, even when a local source is registered.

For local reads, also ensure the SDK client has initialized (registers `registerLocalQuerySource`) or call `registerSeedQueryLocalSource()` / `registerLocalQuerySource` yourself.

## ENS (`@seedprotocol/query/ens`)

Go from an ENS name to its publication's Seeds, decode a contenthash, and show attesters by name. Every function takes a viem client on the ENS chain; `viem` is an optional peer, so install it yourself (`npm install viem`). See [docs/ENS.md](../../docs/ENS.md).

```ts
import { getSeedPublication } from '@seedprotocol/query/ens'

const pub = await getSeedPublication(mainnetClient, { name: 'alice.eth' })
if (pub) await queryBySchema(pub.schemaName, { attesters: [pub.publisher] })
```

## License

MIT
