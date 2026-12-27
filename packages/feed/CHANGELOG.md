# Changelog

All notable changes to this package are documented in this file.

## Unreleased

#### Changes

- Feed items leave out the `readAt` that `@seedprotocol/query` puts on related seeds, so a feed built again from the same attestations has the same content.

## 0.8.6 (2026-12-27)

#### Fixes

- Cache file names contain only letters, digits, `-` and `_` before `.json`. A requested name with slashes and dots could write a file outside the cache folder. Names of up to 120 of those characters keep their file names.

### Commits

#### Fixes

- cache files stay in the cache folder (adc57793)

#### Other

- match the guides to the code (c67bbbd8)

## 0.8.5 (2026-12-11)

#### Breaking

- **Breaking:** Requires Node 22.12 or later. `engines.node` is `>=22.12.0`; it was `>=20.18.1`. Node 20 reached end of life in April 2026.

#### Fixes

- Atom feeds write the feed's `<author>` from `author` in the site config. It was never written.
- Atom `<content>` carries `type="html"`. Without it, readers showed the item's HTML as text.
- `itemMarkdown` writes the authors of the first of `authors`, `Authors`, `author`, `Author` that has a name. An empty `authors: []` hid a populated `author`.
- An RSS item value containing `]]>` is written as it is. The pretty printer added line breaks and indentation inside it.
- `llmsTxt` also percent-encodes newlines, other control characters and `<` and `>` in link URLs. They broke the link line.

#### Other

- feedsmith 3.1 (from 2.9). It takes fast-xml-parser 5.12, which clears the fast-xml-parser advisories.
- xmlbuilder2 5 (from 4). RSS output is unchanged apart from the `]]>` fix above.
- turndown 7.2.5 (from 7.2.0), still pinned exactly. 7.2.1 fixes the indentation of content inside ordered list items in `htmlToMarkdown` output, and 7.2.2 replaces the regular-expression trim.

### Commits

#### Fixes

- itemMarkdown skips empty authors fields; llmsTxt encodes newlines and angle brackets (4b12bb66)

## 0.8.4 (2026-12-05)

#### Breaking

- **Breaking (types):** `loadFeedConfig()` returns `ipfsGateway` (`string | undefined`), a new required field in its return type: code that builds or mocks that object must add it.

#### Other

- `itemMarkdown` collapses whitespace in the title it writes after the front matter, so a title with a newline stays on the `# ` heading line.
- `itemMarkdown` lists a single `author` or `Author` Relation under `authors`, as it does an `authors` array.
- `llmsTxt` percent-encodes spaces and parentheses in link URLs so the Markdown link stays whole.
- A storage id with a scheme (`ipfs://<cid>`, written by `ipfsBlobStore`) links through an IPFS gateway as `<gateway>/ipfs/<cid>` and is its own `guid`; `FEED_IPFS_GATEWAY` sets the gateway (default `https://ipfs.io`). The item's link was `https://<gateway>/raw/ipfs://<cid>` and its `guid` `ar://ipfs://<cid>`. An id with another scheme keeps the attestation link.
- `ResolveMediaRefResult.reason` is now the `ResolveMediaRefReason` union, re-exported from `@seedprotocol/arweave`; it was `string`.

### Commits

#### Fixes

- sdk, archive: read an ipfs:// storage id through its blob source in Html and archives (ad55a785)
- publish: recognise restored repeating errors in the built package (98cc540c)
- arweave, rdf: read an ipfs:// storage id as a URI, not an Arweave id (cbf027bf)
- one-line item title, single author Relation, encoded llms.txt link URLs (6e7308d3)

#### Other

- CHANGELOG corrections for 0.8.3, ResolveMediaRefReason, released-section check (22cc5e1d)

## 0.8.3 (2026-11-23)

- Depends on `image-size` `^2.1.0` (was `^1.1.1`). Versions up to 2.0.2 loop forever on a crafted ICNS file; a feed reads the first 8 KB of each Arweave image to size it.
- `itemMarkdown(record, { url, license })` renders a record as Markdown for agents: YAML front matter with its title, seed UID, version UID, attester, schema, creation time, authors, summary, URL and licence, then the body converted from HTML. `htmlToMarkdown` is the converter on its own: it drops scripts and styles, keeps tables as HTML and replaces `data:` images with their alt text. New dependency: `turndown`.
- `llmsTxt` writes an `llms.txt` index of a publication, and `llmsTxtItemLinks` turns records into its links. See `docs/AGENT_READABLE.md`.

### Commits

#### Features

- rdf: Markdown, llms.txt and JSON-LD script for agent-readable pages (7a4288ac)

## 0.8.2 (2026-11-09)

- **Breaking:** `parseRssString`'s `authorList` and `creatorList` hold names as strings, each once. An Atom `<author>` was the parser's element object (`{ name: ['Mira Chen'] }`), and a name repeated in another case or spacing was listed twice. Names match as @seedprotocol/mapping's lookups do (whitespace collapsed, case-folded), and the first spelling is kept.
- An Atom entry always gets a valid `<updated>`, which RFC 4287 requires. An item's `updated` that is empty, isn't a date, or is a number falls back to its published time, then to the time the feed is built. `''` left the element out, `'garbage'` was written as is, and `0` threw from feedsmith.

### Commits

#### Breaking

- mapping: single-relation lookups, renderLookup in every layout, Atom updated (1f31bff2)

## 0.8.1 (2026-11-04)

- `parseRssString` adds `creatorList` and `authorList` to an item, keeping a repeated `dc:creator` or `author` that `creator` and `author` collapse to the first.

### Commits

#### Features

- mapping: a repeated dc:creator or author stays a list (0bcb9bee)

## 0.8.0 (2026-10-30)

- Atom: a present `null` in an item's `updated` or `links` keeps the default (the pubDate, or the item's link). `{ updated: null }` gave an entry with no `<updated>`, which RFC 4287 requires.

### Commits

#### Fixes

- Atom null fields keep defaults; lookup keeps split; probeGateway refuses a bare signal; changelog wording (624605e5)

## 0.7.13 (2026-10-29)

- **Breaking:** an item with a storage transaction and no link of its own has the RSS `guid` `ar://<transactionId>` (D34), so Atom entry ids and JSON Feed item ids are that too (D26). Its `link` is still the public gateway URL. The guid was the gateway URL, so changing `arweaveDomain` changed every such item's guid and feed readers showed the items again; after this release they show them again once more, then never on a gateway change. RSS marks these guids `isPermaLink="false"`. A guid is no longer moved onto the public gateway with the item's other Arweave links. A cached feed body keeps the old guids until it is rebuilt.
- An Atom entry keeps an item's own `title`, `updated` and `links` again. 0.7.12 moved the item's fields before the defaults, so the defaults replaced them.
- `engines.node` is `>=20.18.1`, the range `@seedprotocol/eas` declares. Feed declared none.

### Commits

#### Breaking

- a stored transaction's guid is ar://<id>, so it survives a gateway change (D34) (c4131e0e)

#### Fixes

- Atom entries keep an item's own title, updated and links (e8425b31)
- arweave, query: export ARWEAVE_GRAPHQL_TIMEOUT_MS, restore status JSDoc, Node engines follow eas (81587295)

## 0.7.12 (2026-10-27)

- The published `.d.ts` files resolve under `moduleResolution: node16` and `nodenext`: relative imports carry `.js` (or `/index.js`). Without the extensions, named re-exports were typed `any` and names re-exported with `export *` were missing (TS2305).
- Feed items and media links use the public gateway (`arweaveDomain`, default `arweave.net`) for every Arweave link, in link fields and in Html fields (ADR 0025). A feed server reading through a Hyper sidecar emitted sidecar URLs, and Html published with `ar.seedprotocol.io` links kept them.
- **Breaking:** Atom entry ids and JSON Feed item ids are the item's RSS `guid` (its `guid` field, else its link), so the three formats identify an item the same way (D26). They were the Seed UID. Feed readers show each item of an existing Atom or JSON feed once more as new after the upgrade.
- The stale fallback (served when a rebuild fails) serves only a body built for the same site config. With two sites on one cache directory, a failed build could be served the other site's feed. Cache entries written before 0.7.12 have no site config recorded, so the stale fallback never serves them.
- A weak `If-None-Match` (`W/"…"`) for the current ETag gets a 304. Proxies that compress the response mark its ETag weak, so their clients never got one.
- An archive request whose year or month isn't an integer (`NaN` from a non-numeric path segment) returns 400 instead of passing the range check and failing with 500.

### Commits

#### Breaking

- Atom and JSON Feed ids use the RSS guid (5c31f134)
- arweave, query, sdk: one getArweaveUrlForTransaction; feeds emit public Arweave links (1219b7ec)

#### Features

- arweave: arweave.net is the default host; public fallbacks behind a sidecar or proxy (18eec823)

#### Fixes

- stale fallback matches the site, weak If-None-Match, 400 for NaN archive params (52a53cd2)

## 0.7.11 (2026-10-24)

No user-facing changes; released at the same version as the other packages.

## 0.7.10 (2026-10-24)

### Commits

#### Fixes

- build: pin @types/bun to 1.4.3 (0dd3ed34)

## 0.7.9 (2026-10-22)

- Page 1 of a feed asks `@seedprotocol/query` on every request and rebuilds its cached body only when query's collection ETag changed, so new and changed posts appear on the next request instead of up to `CACHE_TTL` (an hour) later. Each request costs one round of indexer requests when query's collection is cached, none within `CACHE_MAX_AGE`. Page 1's `Cache-Control` max-age and s-maxage are now `CACHE_MAX_AGE` (default 0) instead of 3600, so clients and CDNs revalidate and get a 304 when nothing changed.
- Feed ETags no longer change when an unchanged feed is rebuilt: page 1's comes from query's collection ETag, later pages' and archives' from the body. Before, every rebuild (each TTL) produced a new ETag.
- A cached body is only served for the same site config overrides and cache-bust value it was built with. Before, a `handleFeedRequest` call with other `siteConfigOverrides` could get another site's cached body.
- Archive feeds fall back to their last cached body when building fails, like the main feed; the fallback sends `Warning: 110` and `X-Cache: STALE`.
- `fetchFeedItemsBySchemaName` returns the items with query's collection ETag.
- Archive months are UTC, matching `queryBySchemaForMonth`: the main feed's `prev-archive` link and an archive's `next-archive` link are computed in UTC rather than server-local time.
- Image metadata for items of schemas other than `image` comes from the image their enclosure uses (a feature or cover image whose Arweave URL lacks its size or type), not from the item's own storage transaction, which for a post is its HTML body. `image` items still use their own storage transaction. A cold feed probes one transaction per item with an image instead of one per item.
- Breaking: `FEED_SITE_URL` is removed. It had no effect: item links always use `FEED_ITEM_URL_BASE` or its default (the chain's EAS explorer, else `https://easscan.org`). `loadFeedConfig()` no longer returns `siteUrl`, and `TransformOptions` drops `siteUrl` and requires `itemUrlBase` and `itemUrlPath`. The site config's `siteUrl` (channel links) is unchanged.
- `initializeFeedPlatform` is `initializeQueryPlatform`: it keeps EAS and Arweave clients a host app or the SDK already registered and registers the Node ones otherwise. Before, it replaced them with Node clients on every first call. Breaking: `initializeSeedClient`, `getClient` and `teardownSeedClient` are removed; `teardownFeedPlatform` replaces the last.
- Breaking: `FEED_EXPAND_RELATIONS` is removed and feeds always assemble with `relations: 'expand'`. Setting it to `false` fetched the same related seeds but left Image and author relations as seed UIDs, so items lost their image enclosures and author names. `loadFeedConfig()` no longer returns `expandRelations`.
- A feed body read back from the disk cache keeps its ETag and expiry. Before, loading it into memory gave it a new ETag (so the next `If-None-Match` missed) and a full `CACHE_TTL`, including page 2+ and archive entries that should expire after `CACHE_PAGE_TTL` / `CACHE_ARCHIVE_TTL`.
- Image metadata probes stop at the first gateway that answers, image or not; only an error or a non-ok status moves to the next gateway. When no gateway answers, nothing is cached and the next request probes again; before, the transaction was cached as "not an image" for `IMAGE_METADATA_TTL` (7 days). `ArweaveImageService.detectImage` returns null in that case.
- Image metadata is cached whenever `IMAGE_METADATA_ENABLED` is on, including when content caching is off (the development default), and at most 8 probes run at once.
- Archive feeds get image metadata (enclosure size and dimensions) like the main feed.
- A page whose last item fills it exactly no longer links a `next` page that would be empty: the handler fetches one item past the page to tell.
- `FEED_PAGE_SIZE` that isn't a positive integer gives the default 25 instead of `NaN`.
- The cache config is read once per process instead of on every request, and per-request logs (cache hits and misses, item counts, image probes) only print under `DEBUG=seedFeed`.
- Breaking: `GraphQLItem` (use `FeedItem`), `enrichImageSeedCloneForFeed`, `FEED_RICH_BODY_STORAGE_SCHEMAS` and `isFeedRichBodyStorageSchema` are no longer exported. Import `enrichImageSeedClone`, `RICH_BODY_STORAGE_SCHEMAS` and `isRichBodyStorageSchema` from `@seedprotocol/query`.
- `FeedItem` names the feed entry type. `GraphQLResponse` and the Express `Request`, `Response` and `ApiHandler` types are removed (none were exported from the package).
- `express`, `@types/express` and `graphql-request` are no longer dependencies. `debug` is a new one: the per-request logs print under `DEBUG=seedFeed`.
- `CACHE_BACKGROUND_REFRESH` and `CACHE_REFRESH_INTERVAL` are no longer read; they never did anything.

### Commits

#### Breaking

- remove FEED_SITE_URL and the item-link branches it fed (a74c5944)
- start up through query, keep registered clients (091446a2)
- drop FEED_EXPAND_RELATIONS, always expand relations (583dc993)
- query: remove deprecated aliases (dfe0c27e)

#### Features

- key cached feed bodies on query's collection ETag (c8005844)
- query: relations option with a uids mode that skips related seeds (57e6c5fd)

#### Fixes

- query: register NodeEasClient on Node when no EAS client is set (788627f6)
- query: monthly archives use UTC month bounds (7fce0a25)
- probe the enclosure image, not the item's own transaction (eb5f6a9e)
- cache, image probe and pagination fixes from the audit (cb1ee8dc)

#### Other

- correct env var and rich-field docs (803c2bfc)
- import query helpers directly, FeedItem type, drop unused deps (a3079128)

## 0.7.8 (2026-10-20)

No user-facing changes; released at the same version as the other packages.

## 0.7.5 (2026-10-17)

### Commits

#### Fixes

- packages: top-level types for legacy resolvers; query main -> Node build (12c51228)

#### Other

- packages: audit feed, feed-hyper, gateway-hyper, mapping, publish, query READMEs (1a5d7ee4)
- packages: add sdk README, fix root README, add homepage/bugs metadata (3d89c932)

## 0.7.4 (2026-10-15)

### Commits

#### Other

- design docs and READMEs agree with the code (749df1a6)

## 0.7.3 (2026-10-14)

### Commits

#### Fixes

- query: use already-registered EAS/Arweave clients instead of loading /node (005e192f)

## 0.7.1 (2026-10-10)

### Commits

#### Fixes

- stop feed defaults mutating query cache records (d1d16f67)
- query: check cache hits for changes instead of rebuilding or going stale (5ec227f7)

## 0.6.10 (2026-10-04)

### Commits

#### Other

- Fixing gas estimation. v0.6.10 (d5b161a1)

## 0.6.8 (2026-10-03)

### Commits

#### Features

- sdk: record the EAS chain in the local DB and refuse cross-chain writes (7d8af9d5)

#### Other

- Lots of bug fixes (a3a7f146)

## 0.6.7 (2026-10-01)

_Also covers 0.6.4, 0.6.5, 0.6.6, published from commits in this range._

### Commits

#### Other

- Final edits (687d320b)
- Add Arweave gateway circuit breaker for probe and image fetches. (8f572026)

## 0.5.3 (2026-09-17)

_Also covers 0.5.2, published from commits in this range._

### Commits

#### Features

- query: lift collection and item caching from feed (bd71aa60)
- emit media URLs for Image relations, not EAS links (339baf07)
- arweave: prefer proxyBaseUrl as http-proxy gateway path (13775b17)
- query: add remote canonical Seed JSON package and rewire feed (65db70b6)

## 0.5.1 (2026-08-29)

### Commits

#### Features

- resolve Arweave gateway from env at platform init (14db965c)
- resolve image metadata via gateway sidecar when active (5fc656af)
- use feedUrl for document self-links (9b10a636)

#### Other

- depend on eas and arweave instead of full sdk (eb10157f)

## 0.5.0

### Changed

- Depends on `@seedprotocol/eas` and `@seedprotocol/arweave` instead of `@seedprotocol/sdk`.
- `initializeSeedClient` now registers lean EAS/Arweave Node platforms (no full SDK client init).
