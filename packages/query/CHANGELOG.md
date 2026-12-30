# Changelog

All notable changes to this package are documented in this file.

## 0.8.7 (2026-12-30)

#### Features

- `SeedRecord.readAt`: the time, in unix seconds, as of which a record was read from EAS, for making a receipt of what a page shows, including from a cached record. It is the local clock just before the call's first EAS request, or `asOf` when the read was pinned to an earlier time. It covers the related seeds nested in `data`, which carry none of their own. A record read from the local database has none. A new `readAt` alone doesn't change the collection ETag.
- New `seedReceipt(record, options)` and `seedReceipts(records, options)`: a receipt (`packages/verify/SPEC.md`) for the properties and related seeds a record shows, read again from EAS at `options.asOf`, else the record's `readAt`. A value is claimed only when the attestation its key held at `asOf` holds it; keys no attestation holds are skipped, and the others are returned in `leftOut` with a reason. A related seed in a list is keyed `key[n]`, `n` its position in the attested list, whatever order the page shows. Records that share an `asOf` are read together: one request for their seeds and one for the seeds their relations name. An unreachable indexer, a Seed the indexer doesn't have at `asOf`, or a Version that wasn't the Seed's then gives `{ receipt: null, reason }`. A record with no `asOf` and no `readAt` throws a TypeError, and an `asOf` that isn't unix seconds a RangeError. A stored body gets a `storage` entry when the record shows its uid, an Arweave link to its transaction (URL, `ar://`, `/raw/<id>` or the bare id) or, for a single Html field, its hydrated text: the `storage_transaction_id` attestation, the transaction id and the body's SHA-256, taken from the upload's `Content-SHA-256` tag (one request for every body of the call) or else hashed from the bytes a read gateway serves. An encrypted body's hash is the stored envelope's. A seed that is itself an Html, Image or File gets its entry under `storage_transaction_id`. Any other string shown in its place (another transaction, another URL, an empty string, text in an Image or File field) is in `leftOut`, as is hydrated text in a list of Html, since nothing says which attested entry it is. A body whose id can't be read, or that no gateway serves, is in `leftOut` too, and the rest of the receipt stands. So is a body whose storage seed another attester made, hydrated text in a record with no `readAt` (read from the local database), an expanded related seed whose `versionUid` isn't its Version at `asOf`, and an empty list shown for an attested one. Hashes from tags are kept in memory by transaction id; hashes of served bytes are computed again on each call, reading at most 8 bodies at a time.
- With models set, `queryBySchema` and `queryBySchemaForMonth` list a renamed model's seeds under all its names (`previousNames` in the schema file), in one page order. Each record's `schemaName` is the name its Seed is attested under. Without models a name still reads one EAS schema.
- `LocalQueryDataSource.listSeedsBySchemaName` and `listSeedsBySchemaNameForMonth` receive `earlierNames` (`SeedListNames`).

#### Changes

- Records cached on disk by an earlier version are read again.
- When a Version has two Lists that share a key, the newest is read. It was whichever came last. A List is attested under a second name when its related model is renamed.

#### Fixes

- Two attestations of one Version that fill the same record key (one field name under two schemas, or two fields sharing a key, Lists aside) now give the key the value `@seedprotocol/verify`'s SPEC.md picks: the least `timeCreated`, then EAS `time`, then uid. Before, the indexer's order decided. Version changelog snapshots follow the same rule.

### Commits

#### Features

- eas, verify, rdf: read a renamed model under all its names (b6af2e1a)
- storage entries in receipts (462cb874)
- seedReceipt for properties and related seeds (c74b7808)
- readAt on SeedRecord (d3c9469a)

#### Fixes

- a key two attestations fill holds SPEC's pick (5242072c)
- receipt follow-ups from the receipts review (7dbea2ee)
- receipt claims by attester, Version and readAt; hashing limits (7b70cb99)
- receipt storage claims only shown content (a409aca2)
- match receipt list entries one by one (b3636a22)
- no readAt on nested related seeds (562d786a)

#### Other

- renaming a model with published items; accept ADR 0043 (70882aaa)
- making and embedding receipts (af7076dc)

## 0.8.6 (2026-12-27)

#### Features

- New `toPathSegment(name)`: a name as one file name segment of letters, digits, `-` and `_`, with a hash of the name added when it had to change.

#### Changes

- The rules that name and read record fields, `changelogValuesEqual` and the List relation keys come from `@seedprotocol/eas/lite`, which `@seedprotocol/verify` shares. Query's exports are unchanged.

#### Fixes

- Two attestations of one property made in the same second: which one is current no longer depends on the order the indexer returns them in. The later `time` wins, then the lower uid.
- Numeric-array fields in records and changelogs hold decimal strings (`'["16","2"]'`). They held the JSON of the indexer's `{ type: 'BigNumber', hex }` objects.
- `getSeedAttestations` gives the entries of an integer array property as decimal strings. Entries the indexer returns as `{ type: 'BigNumber', hex }` read as `[object Object]`.
- `getClaims`, `claimsByIdentity` and `pendingFor` return a copy of a cached answer. They returned the cached object, so sorting or editing a result changed what later reads returned.
- Clearing the query cache deletes only its own files, in `items/` and `collections/`. It also deleted every other `.json` file at the top of the cache folder, such as feed's.
- `queryBySchemaForMonth` returns every Seed of the month from EAS. It stopped at the newest 1,000 without saying so, and feed archives, which use it, left out the rest.
- `getSeed` with `include: 'changelog'` returns null for a Seed whose Versions are all revoked, as `getSeeds` leaves it out. It returned a record with an empty `versionUid`, and with the cache on `getSeeds` returned that record too if `getSeed` had read the Seed first.
- `assembleSeedChangelog` gives the same answer for a Seed uid in upper case. It returned an empty changelog.
- Cache files of two schema names that differ only in characters other than letters, digits, `-` and `_`, or only after 120 characters, are separate. The names shared a file.

### Commits

#### Fixes

- feed: cache files stay in the cache folder (adc57793)
- getSeed and getSeeds share one read (03492d39)
- month listings return every Seed of the month (3bd22d39)
- cached claim and pending answers are copied; clearing the cache keeps other files (b03d03e8)

#### Other

- verify: README, changelog, live trial check (8532cfa9)
- record values come from eas/lite (d85acd2b)
- read field rules from @seedprotocol/eas/lite (0957e5b3)
- sdk: a local delete hides an item from listings, not from reads by uid (e4879595)

## 0.8.5 (2026-12-11)

#### Breaking

- **Breaking (types):** `QueryBySchemaResult` has a required `hasMore`, true when the listing has Seeds after the page: code that builds or mocks that object must add it. `queryBySchema` reads one Seed past `limit` with the page to find out, so paging needs no extra request. A page can have fewer than `limit` items and still have more after it, so page on while `hasMore` is true.
- **Breaking:** Requires Node 22.12 or later. `engines.node` is `>=22.12.0`; it was `>=20.18.1`. Node 20 reached end of life in April 2026.

#### Features

- New `getClaims(standInUids)` and `claimsByIdentity(identityUid)`: who holds a stand-in identity, and which stand-ins an identity holds, by Ask and Claim attestations (`seedprotocol.claimAsk`, `seedprotocol.claim`). A Claim counts when it and its Ask are unrevoked, the Ask is by the stand-in's attester, the Ask's key signed the Claim (`claimKeyDigest`), the Claim's attester attested the named identity, it is the first signed Claim on its Ask, and it is the newest such Claim on the stand-in. The stand-in's attester can claim it for their own identity with no Ask. Both reads check a cached answer against EAS before reusing it. Reading claims needs viem.

#### Fixes

- `getLicense` returns null for a Seed revoked by `asOf` (default now). It returned the license of the revoked Seed. A pin with an `asOf` before the revocation keeps its answer. `getLicenseHistory` is unchanged.
- `getSeedAttestations({ asOf })` leaves out a Seed revoked by `asOf`, as a read without `asOf` leaves out a revoked Seed. It returned the Seed's record and attestations as if it were live. `readSeedAtTime` returns a Seed revoked by `asOf` with no `version` and no properties, and its `seed.revoked` now means revoked by `asOf`: it was the Seed's current state, so a read from before the revocation said `true`.
- `diffVersionSnapshots` reports a real camelCase property that sits beside a snake_case one (`foo_bar` and `fooBar`) in `changedKeys`. It treated `fooBar` as the alias of `foo_bar` and left it out.

#### Other

- The licensing code loads on the first `getLicense` or `getLicenseHistory` call, not when `@seedprotocol/query` is imported.
- multiformats 14 (from 13) for ENS contenthash decoding. It rejects some malformed CIDs and multibase strings that 13 accepted, such as a non-minimal varint codec; `decodeContenthash` throws its `TypeError` on those.
- @noble/hashes 2 (from 1.8). Hashes, and the ids and UIDs built from them, are byte-identical. 2.x is ESM only.

### Commits

#### Features

- getClaims and claimsByIdentity (518b58c8)

#### Fixes

- asOf reads treat a Seed revoked by asOf as not live (a6e647a2)
- mcp: queryBySchema reports hasMore; list_seeds reads the Seed list once per page (37b47031)
- mcp: list_seeds shows no Seed twice; alias skipped only when an alias in every snapshot (915b91c5)
- diffVersionSnapshots reports a real camelCase property (f82bd12f)
- getLicense returns null for a Seed revoked by asOf (8a81cecf)

#### Other

- load licensing on the first license read (84a72828)
- claims reads and helpers (f0a924c5)

## 0.8.4 (2026-12-05)

- `listSeedsBySchemaName` and `listSeedsBySchemaNameForMonth` on the remote source leave out property attestations that share the model's schema UID (an `author` property under `bytes32 author`); they returned them as seeds of the model. `limit` and `skip` now count seeds only.
- `diffVersionSnapshots` lists a snake_case property once in `changedKeys`, as snake_case. It listed the property under its camelCase alias as well, so `get_changelog` in `@seedprotocol/mcp` printed each change twice. `before` and `after` still carry both keys.
- `EnsViemMissingError` documents that only Node's missing-module errors become it; a bundler's failure is not wrapped.
- `getLicense({ seedUid, versionUid?, asOf?, catalog? })` and `getLicenseHistory(seedUid)`: the license offered on a Seed for a pinned Version and time, and every change of it, by the rule in ADR 0039. They read EAS on every call. Query now depends on `@seedprotocol/licensing`.
- New pair reads: `getInclusions(publicationUids)`, `inclusionsForPosts(postUids)`, `getStaff(publicationUids)` and `mastheadsForIdentity(identityUid)`, with types `Inclusion`, `PostInclusion` and `PairReadOptions`. They list the posts live in a publication and the identities on its staff by the Inclusion and Staff pair rules (ADR 0037): both halves by the right seed attesters, the newest of each unrevoked and linked, and for an Inclusion a live pinned Version of the post by its attester. Each Inclusion carries a `pin` to pass to `getSeeds(uids, { pins })`. Halves by anyone else and pairs whose seeds share an attester are ignored.
- New `pendingFor({ publicationUids?, attester? })`, with types `PendingHalf` and `PendingForFilter`: the Inclusion and Staff first halves no one has answered, meaning offers to the given publications and offers or asks waiting on the given attester. A half counts as answered once a half of the same schema by the other side's seed attester references it, revoked or not, so it doesn't wait again after a Remove or a Leave. Each row has `kind`, `half` (`'author'` for an offer, `'owner'` for an ask), the uid, schema, attester, recipient, `timeCreated` and the seeds it names. Answers are cached and checked like the other pair reads.
- The cache's change check can also ask for attestations of given schemas by, or addressed to, given addresses (`SeedDependencies.halves`, `QueryDataSource.listChangesSince({ halves })`), so a cached pair answer sees a new offer, whose `refUID` is zero, and a revoked half on either side. `AttestationChange` has optional `schemaId`, `attester` and `recipient`. `QueryDataSource` has an optional `listPairHalves`, which the remote source implements.

### Commits

#### Features

- pendingFor lists unanswered Inclusion and Staff halves (b92a7d07)
- live Inclusion and Staff pair reads (b3501fa8)
- getLicense and getLicenseHistory (b1f5e35c)

#### Fixes

- eas: seed reads return only attestations with refUID zero (4ebfc7f7)
- publish: recognise restored repeating errors in the built package (98cc540c)
- list a snake_case property once in a version diff (dc2a2d65)
- a pinned Version revoked by asOf has no license (59efd547)

## 0.8.3 (2026-11-23)

#### Breaking

- **Breaking:** `viem` is an optional peer dependency, used only by `@seedprotocol/query/ens`. Apps that read ENS add `viem@^2` themselves; `archive`, `rdf` and other installs of query no longer pull it in. Without it, `@seedprotocol/query/ens` still imports and `decodeContenthash` and `parseSeedPublicationRecord` work, while `getEnsContenthash`, `getSeedPublication` and `getEnsNames` reject with the new `EnsViemMissingError` (code `ENS_VIEM_MISSING`).
- **Breaking:** `queryBySchema` and `queryBySchemaForMonth` give every record the model's EAS name (`easName`), as `getSeed` and `getSeeds` do, whatever form the name was passed in. `queryBySchema('Post')` returned records with `schemaName: 'Post'`, and a later `getSeed` of one of them returned `'Post'` from the item cache where a fresh read returned `'post'`. Collections are cached under the EAS name too, so `queryBySchema('Post')` and `queryBySchema('post')` share one, and `CacheManager.clearCollection` and `getCollection` take the name in any form. `clearCollection('post')` left a collection read as `'Post'` cached.
- **Breaking:** A custom `QueryDataSource` receives the model's EAS name (`easName`) as `schemaName` in `listSeedsBySchemaName` and `listSeedsBySchemaNameForMonth`, as `queryBySchema` and `queryBySchemaForMonth` now pass it. It received the name as the caller passed it, so a source that compares it to a stored name in the caller's case should compare the EAS name.

#### Other

- `getSeeds` and `getSeed` with `include: 'data+changelog'` read the properties once and build the data from the changelog's read: three indexer requests (seeds, versions, properties) before related seeds, not four. `getSeed` with a changelog also no longer reads the seed and its versions a second time.
- `decodeContenthash` throws a `TypeError` for a contenthash whose codec is cut off mid-varint (`0xe3`), as its JSDoc says. It threw the `RangeError` from `multiformats`.

### Commits

#### Fixes

- EAS schema names, one property read, contenthash varint, viem optional peer (4c9371bb)

## 0.8.2 (2026-11-09)

- **Breaking:** `queryBySchema` and `queryBySchemaForMonth` list Seeds under the model's schema UID (`bytes32 <easName>`, zero resolver, revocable) instead of any schema carrying the name (ADR 0035). A schema someone else named the same no longer adds its attestations, and `BlogPost` lists the same Seeds as `blog_post`. A name in another case finds the model's Seeds: `queryBySchema('Post')` listed none and now lists the `post` Seeds.
- **Breaking:** `readSeedAtTime` reads by the rule `getSeedAttestations({ asOf })` uses: it reads a uid in any case, throws a `RangeError` for an `asOf` that isn't finite, returns undefined for a seed created after `asOf`, and lists only the Versions made by then. It starts the query platform as the other reads do, with the one-copy check. It was case-sensitive, returned a seed before it existed and Versions after `asOf`, and threw `QueryClient not configured` in a fresh process.
- A body no read gateway returned is read again on the next cache hit. `getSeed`, `getSeeds` and `queryBySchema` cached such a record with its transaction URL in place of the body and served it until the seed changed on EAS, so a post read while gateways didn't have its body yet showed the URL for good in that process. The cached entry is updated once the body loads. Within `maxAge`, a collection still comes back without the retry.
- `SeedRecord.unreadStorage` names the storage fields whose body no read gateway returned; absent when every body was read. `hydrateArweaveRichTextInItems` returns the same names for each item.
- `getSeeds` takes `getSeed`'s `include` and `changelog` options and returns `GetSeedResult` records, each with its own `changelog`. Every seed's changelog is built from one request for the properties of all their live Versions, so 40 seeds with `include: 'changelog'` are three indexer requests rather than three per seed. `since` and `limit` filter each seed's entries after that request. With `include: 'changelog'`, a seed whose Versions are all revoked is left out. The option types share the new `ChangelogReadOptions`.
- A cached changelog from `getSeed` is read again when any of the seed's live Versions changes. It depended only on the Versions its entries named, so with `since` set, a patch to an older Version left the cached changelog in place.
- `QueryModels` accepts a `SchemaFileFormat['models']` from `@seedprotocol/sdk` with no cast, as its JSDoc said. It failed to compile (TS2559): every field of its property type was optional and shared none with a schema file's.
- An unfilled reference slot (a non-zero relation value below 2^32 that the publisher's `multiPublish` never filled) is left out of changelog entries and `getSeedAttestations`, as records leave it out: a relation holding one is absent and a list drops it. A changelog showed the placeholder as a value change, and `getSeedAttestations` returned it as a related seed uid.
- `hydrateArweaveRichTextInItems` leaves the link in place when the body is an encrypted envelope (ADR 0033) that no read transform decrypted.
- `@seedprotocol/query/ens` reads ENS names through a viem client you pass in (ADR 0032, [docs/ENS.md](../../docs/ENS.md)). `getSeedPublication` reads the `io.seedprotocol.publication` text record (JSON: `schema`, `publisher`, `feed`, `chainId`) and the contenthash, and returns the `schemaName` and `publisher` to pass to `queryBySchema`. `getEnsContenthash` and `decodeContenthash` decode EIP-1577 contenthashes for IPFS, IPNS, Swarm and Arweave. `getEnsNames` maps attester addresses to primary names. Wildcard names and CCIP-Read resolvers work through the Universal Resolver. viem and `multiformats` are now dependencies; the package root doesn't import them.

### Commits

#### Breaking

- eas, sdk, publish: identify schemas by definition-derived UID, not by name (63610e20)
- eas, rdf: QueryModels typing, unfilled references, readSeedAtTime, uid case (d122f018)

#### Features

- changelogs for many seeds in one getSeeds read (eb4cc6db)
- sdk: keep unopened encrypted envelopes out of text and media reads (ee9a618e)
- read ENS names through @seedprotocol/query/ens (7d9aaea4)

#### Fixes

- read an unread Arweave body again on a cache hit (0c4822d2)

## 0.8.1 (2026-11-04)

- `getSeedAttestations` takes `asOf` (unix seconds) and reads what EAS held then, by `readSeedAtTime`'s rule: attestations made later are left out, and one revoked after `asOf` counts as live. It reads EAS, so `source: 'local'` throws and `'auto'` reads remote. A pin's own `asOf` or `versionUid` narrows it further. The new `GetSeedAttestationsOptions` type names the options.
- `SeedAttestations` has `versions`: the seed attester's live Versions up to the record's Version, oldest first (`SeedVersionAttestation`: `attestationUid`, `attester`, `timeCreated`). Code that builds its own `SeedAttestations` (a mock, say) needs the field.
- `listRelationEasName(propertyName, ref)` is exported: the EAS name the SDK publishes a List relation under.
- `readSeedAtTime(seedUid, asOf?)` reads what EAS held for a seed at `asOf` (unix seconds): its Versions from the seed's attester, the newest Version live then, and per property schema on that Version the attestation current then, from the Version's attester. The newest live attestation is current, else the newest one, which comes back `revoked` (a retraction). `revoked` means revoked by `asOf`. Without `asOf` it reads the latest state and reports the time of the last attestation or revocation on the Version. It moved from the SDK, where reproducible archive exports use it.

### Commits

#### Features

- getSeedAttestations takes asOf and returns the Version history (c555dec5)
- rdf: read a Schema's sidecar as a lens over the state graph (27c71f5e)

#### Other

- readSeedAtTime moves from the SDK (e1631af4)
- item cache key codes are e6 and e7 (9791787f)

## 0.8.0 (2026-10-30)

- Only `bytes32` and `bytes32[]` properties are relations. Since 0.7.13 a property of any type whose EAS name ended in `_id` or `_ids` came back without the suffix (a `string external_id` as `external`, with no `external_id` or `externalId`), in every `relations` mode and in changelog entries; it is back under its own name. Its value was also fetched as a related seed (before 0.7.13 too) and, with `'expand'`, replaced by that seed when one matched. The name rule now applies only to an attestation with no type. `getSeedAttestations` reports `isRelation` by the same rule, so RDF export no longer links a `string external_id` as a related seed. The item cache codes for `'expand'` and `'uids'` changed (`e6`, `e7`), so records cached in the 0.7.13 shape aren't read.
- `initializeQueryPlatform({ models })` (or `setQueryModels(models)`) takes your schema file's `models`, and List relations come back under their schema keys: `co_author_identity_ids` as `co_authors` and its camelCase copy `coAuthors`, and `featured_portfolio_clip_ids` as `featured`, in every `relations` mode, in changelog entries and in `getSeedAttestations` records. Without models the key is still the EAS name's first word, plural (`cos`, `featureds`): the EAS name doesn't keep where the key ends and the related model starts. Cache keys include the models. `models` and each model's `properties` can be objects keyed by name or arrays with a `name` on each entry.
- **Breaking:** `relations` set to anything but `'expand'` or `'uids'`, such as the removed `'urls'` from JavaScript, throws a `TypeError` before any request. `'urls'` fetched related seeds like `'expand'`, returned UIDs like `'uids'` and cached under the key `undefined-h1`.
- **Breaking:** `queryBySchema` results have `listed`: the number of Seeds the listing returned for the page, before Seeds with no Version were left out. Page on while `listed` equals `limit`; a page with `listed` below `limit` is the last. A short or empty page with `listed === limit` may have more after it, or may end the listing when it held the last `limit` Seeds, in which case the next page is empty. Without it, finding the end took a second listing through `getRemoteQueryDataSource().listSeedsBySchemaName`. Code that builds its own `QueryBySchemaResult` (a mock, say) needs the field.
- Assembled records leave out a relation whose value is an unfilled reference (`isUnfilledReference` in @seedprotocol/eas) and drop such members from a list; neither is fetched as a related seed. Only `0x…20` was skipped before.
- New `getSeedAttestations(seedUids, { source, pins })`: each seed's record with the property attestations it is assembled from, as attested (`easName`, `easType`, `value`, `isRelation`, attestation and schema uids, attester, time). A `SeedRecord` keeps neither the EAS type nor the EAS name, which RDF export needs. It reads the same seeds, versions and pins as `getSeeds`, assembles with `relations: 'uids'` and no storage hydration, and doesn't use the query cache.

### Commits

#### Features

- eas, sdk: readers treat an unfilled reference as no related seed (de73cdfc)
- name List relations from the schema's models (cbcb4766)
- rdf: state-graph export with protocol IRIs, and getSeedAttestations in query (ac4b088e)

#### Fixes

- read schema models written as arrays (74a1f528)
- getSeedAttestations uses the shared relation rule (3781b167)
- only bytes32 properties are relations; listed count on queryBySchema (9c5f90a3)

## 0.7.13 (2026-10-29)

- **Breaking:** `relations: 'urls'` is removed, and `RelationsMode` is `'expand' | 'uids'`. It resolved Html/File relations to URLs like `'expand'` but left other related seeds as UIDs, and it fetched the same related seeds, so it saved no requests. Use `'expand'`, or `'uids'` to skip fetching related seeds.
- **Breaking:** relation properties come back under their schema key in every `relations` mode and in changelog entries: `author_id` as `author`, a list's `author_identity_ids` as `authors`. With `relations: 'uids'` they kept the EAS name (and its camelCase copy, `authorId`), and with `'expand'` or `'urls'` a relation whose related seed was missing or had no storage transaction kept it too, so one record changed shape with the mode and the data. The item cache's option codes changed, so payloads cached in the old shape aren't read.
- Body hydration (`hydrateStorage`) treats a gateway's 4xx other than 429, such as a 404 for a body it doesn't have yet, as a miss: it tries the next read gateway and leaves the first one's circuit closed. A 404 opened the circuit, which took that gateway out of every Arweave read, status check and probe in the process for 60 s.
- Body hydration fetches a `/raw/<id>` link as `{gateway}/raw/<id>` on each gateway. It fetched `{gateway}/<id>`, which on `arweave.net` redirects to a sandbox subdomain and for a manifest returns the manifest's index instead of the manifest.
- **Breaking:** `queryBySchema`, `queryBySchemaForMonth` and `assembleSeeds` leave out a seed with no Versions from its attester, as `getSeed` and `getSeeds` have since 0.7.12. They returned a record with `versionUid: ''` and no properties. `limit` and `skip` still count listed seeds, so a page can come back shorter than `limit` while later pages have more.
- `engines.node` is `>=20.18.1`, the range `@seedprotocol/eas` declares. Query declared none.

### Commits

#### Breaking

- return relations under their schema key in every relations mode (bebbbf88)

#### Fixes

- queryBySchema leaves out seeds with no Versions, like getSeed and getSeeds (b78d932e)
- arweave, feed: export ARWEAVE_GRAPHQL_TIMEOUT_MS, restore status JSDoc, Node engines follow eas (81587295)
- hydration skips a gateway's 404 without opening its circuit, and keeps /raw/ links raw (ec7ada95)

#### Other

- expand-only relation resolution now that 'urls' is gone (14f23342)

## 0.7.12 (2026-10-27)

- **Breaking:** `getSeed` returns `null` for a seed with no Versions from its attester, and `getSeeds` leaves it out. Both returned a record with `versionUid: ''` and no properties. With `source: 'auto'`, a local seed with no Versions is read from EAS, as a seed the local source doesn't have is.
- `getSeed` reads the UID in lower case, like `getSeeds`, so `getSeed('0xAB…')` finds the seed. It returned `null`, because EAS matches UIDs case-sensitively. The record's `seedUid` is lower case.
- `getSeed`, `getSeeds`, `queryBySchema` and `queryBySchemaForMonth` with `source: 'local'` no longer throw `DuplicateEasModuleError` or `DuplicateArweaveModuleError`: a local read uses neither client. `initializeQueryPlatform({ source: 'local' })` skips the checks.
- `queryBySchema(schemaName, { attesters })` keeps seeds attested by one of the addresses, in any case. On the remote source it is part of the EAS request, before `limit` and `skip`, so the read costs those attesters' seeds rather than the schema's. Entries that aren't addresses are ignored; with none left, no items. Like `uidPrefix`, it skips the collection cache. `normalizeAttesters` is exported.
- **Breaking:** `QueryDataSource.listSeedsByUidPrefix` is removed. `listSeedsBySchemaName(schemaName, opts)` takes the filters in `opts` (`uidPrefix`, `attesters`; the `SeedListFilter` type) and applies them before `limit` and `skip`. A custom local source implements the one method.
- **Breaking:** `getArweaveUrlForTransaction`, used for image `arweaveUrl` fields and storage URLs in assembled seeds, is `@seedprotocol/arweave`'s: `{first read gateway}/raw/{id}`. It was `https://{read host}/{id}`. `isArweaveTransactionGatewayUrl` accepts `/raw/{id}` on any host and `/{id}` on a known or configured gateway.
- Body hydration (`hydrateStorage`) fetches each body from the read gateways in order (`getArweaveReadBaseUrls`, skipping gateways whose circuit is open) instead of the one URL in the field, so a body is still found while that gateway is down.
- Hydrated bodies have their Arweave links moved onto this reader's first read gateway (ADR 0025), so Html published with `ar.seedprotocol.io` links shows its images while that gateway is down.

### Commits

#### Breaking

- getSeed lowercases its uid, a seed with no Versions is not found, local reads skip the duplicate-module checks (527973ac)
- eas, sdk: queryBySchema attesters filter (e436bbcd)
- arweave, sdk, feed: one getArweaveUrlForTransaction; feeds emit public Arweave links (1219b7ec)

#### Features

- hydrate bodies across read gateways and re-host their Arweave links (9d347131)
- arweave: arweave.net is the default host; public fallbacks behind a sidecar or proxy (18eec823)

## 0.7.11 (2026-10-24)

### Commits

#### Fixes

- eas, sdk: one store for property schema uids, read by every resolver (0ea6562b)

## 0.7.10 (2026-10-24)

### Commits

#### Fixes

- build: pin @types/bun to 1.4.3 (0dd3ed34)

## 0.7.9 (2026-10-22)

- On Node, `initializeQueryPlatform` registers `NodeEasClient` when no EAS client is registered, as it already did for the Arweave client. Before, a process that used query without the SDK got `DefaultEasClient`, which doesn't use `NodeEasClient`'s TLS and keep-alive settings, so every new connection to easscan on Node 24.21+ paid the ~1.45 s handshake.
- `queryBySchemaForMonth` bounds the month in UTC on both the remote and the SDK's local source. Before, it used the server's local time zone, so an archive's contents depended on `TZ`, and seeds created near a month edge can move to the neighbouring month.
- Breaking: the deprecated aliases are removed. `expandRelations` is gone (use `relations: 'expand'` or `'urls'`), as are `FEED_RICH_BODY_STORAGE_SCHEMAS`, `isFeedRichBodyStorageSchema`, `feedRichBodyModelPriority`, the `get`/`setFeed…StorageModel(s)` functions and `Feed…StorageModels` types, `enrichImageSeedCloneForFeed`, `hydrateArweaveRichTextInFeedItems`, `parseEasPropertyMetadataForFeed` and its two `…ForFeed` types, and `QueryCacheConfig.backgroundRefresh` / `refreshInterval`. Each had a non-`Feed` name that is unchanged.
- `CACHE_BACKGROUND_REFRESH` and `CACHE_REFRESH_INTERVAL` are no longer read. Neither was ever used.
- A property whose attestation is a removal (`''` for a `string`, a zero `bytes32`; ADR 0021) is left out of the assembled seed, and a zero `bytes32` is never fetched as a related seed. Before, query kept `''` and the zero uid as values and looked the zero uid up. The changelog reports a removal as a change to `undefined`, and version snapshots leave the property out.
- `relations: 'expand' | 'urls' | 'uids'` on every assemble option set (default `'expand'`) replaces `expandRelations` (`true` was `'expand'`, `false` was `'urls'`). `'uids'` is new: relation values stay seed UIDs under their stored keys and no related seeds, versions or properties are fetched, so a cold `queryBySchema` makes three indexer requests instead of up to seven. A `'uids'` record's cache entry depends only on its seed and head version, so a change to a related seed doesn't invalidate it. Its cache key is `e2-…`; `'expand'` and `'urls'` keep the `e1-…` and `e0-…` keys `expandRelations` used.
- A warm `queryBySchema` read is one round of indexer requests instead of two: the change check on the cached collection goes out alongside the seed list rather than after it. It checks every cached seed, listed or not, and no longer asks whether the listed seeds themselves were revoked, since the seed list already leaves revoked seeds out. Related seeds are still checked for revocation.
- `queryBySchema(schemaName, { maxAge })` returns a collection checked less than `maxAge` seconds ago in this process without any request. Off by default; `CACHE_MAX_AGE` sets a default for every call. New, changed and revoked seeds show up to `maxAge` seconds late. Applies where the collection cache does (remote, `skip` 0, no `uidPrefix`).

### Commits

#### Breaking

- feed: remove deprecated aliases (dfe0c27e)

#### Features

- opt-in maxAge window for cached collections (514f5e97)
- relations option with a uids mode that skips related seeds (57e6c5fd)

#### Fixes

- register NodeEasClient on Node when no EAS client is set (788627f6)
- feed: monthly archives use UTC month bounds (7fce0a25)
- eas: fetch only Version attestations as a seed's versions (a631a084)

#### Other

- feed: import query helpers directly, FeedItem type, drop unused deps (a3079128)
- send the collection change check alongside the seed list (fdb38985)
- Clear a property: clear() and clear({ retract: true }) (ADR 0021) (fdd7e375)

## 0.7.8 (2026-10-20)

No user-facing changes; released at the same version as the other packages.

## 0.7.6 (2026-10-17)

- `getSeeds(seedUids, options)` reads many seeds, of any schemas, in one set of indexer requests and returns a `Map` keyed by UID as given. It takes the `getSeed` assemble options (no changelog) and `pins`, and shares the item cache with `getSeed`.
- `getSeed(seedUid, { versionUid, asOf })` reads a seed at one of its versions, with relations expanded and storage hydrated as for the latest, and returns null when the seed has no such version. `asOf` leaves out attestations made after it; a `patch` publish adds property attestations to the current version, so a version uid alone shows later patches (ADR 0011).
- `queryBySchema`, `queryBySchemaForMonth` and `getSeed` return only the seeds asked for. Before, a seed related to one of them that had the same schema (a post linking to another post) came back as an extra record, past `limit`, with its own relations unexpanded, and that record went into the item cache.

### Commits

#### Features

- getSeed versionUid/asOf, and getSeeds for many seeds at once (cf8c9f71)
- assemble a seed at a pinned version, optionally as of a time (21b3f94e)

#### Fixes

- return only requested seeds, not same-schema related ones (3244561e)

#### Other

- reword getUnchangedCachedItems comment (3bacd9ff)
- getSeeds, version reads, ADR 0011 (a058aef3)
- assemble seeds of mixed schemas in one pass (38dba73b)

## 0.7.5 (2026-10-17)

- Values from `uint*` and `int*` property attestations come back as decimal strings. Before, `uint256` and other wide integers came back as the indexer's `{"type":"BigNumber","hex":…}` JSON (ADR 0010).

### Commits

#### Fixes

- decode integer property values to decimal strings (e8ca5d94)
- packages: top-level types for legacy resolvers; query main -> Node build (12c51228)

#### Other

- packages: audit feed, feed-hyper, gateway-hyper, mapping, publish, query READMEs (1a5d7ee4)
- packages: add sdk README, fix root README, add homepage/bugs metadata (3d89c932)

## 0.7.4 (2026-10-15)

### Commits

#### Fixes

- eas, sdk: only a seed's attester can add its versions and properties (73e23776)
- throw when clients are registered on another copy of eas/arweave (aec6c2e7)

## 0.7.3 (2026-10-14)

### Commits

#### Features

- arweave: one read-side seam for Arweave content (8b84c616)

#### Fixes

- use already-registered EAS/Arweave clients instead of loading /node (005e192f)

## 0.7.2 (2026-10-11)

### Commits

#### Features

- freeze cached records outside production and type them read-only (7088617e)

#### Other

- overlap EAS requests that don't depend on each other (92d7aa66)

## 0.7.1 (2026-10-10)

### Commits

#### Features

- look up seeds of a schema by uid prefix (2d8d129d)

#### Fixes

- check cache hits for changes instead of rebuilding or going stale (5ec227f7)

#### Other

- hydrate Arweave bodies in parallel and cache them by tx id (c512d9bf)
- eas: drop the slow schema-name join from attestation reads (b0fcdb37)

## 0.7.0 (2026-10-08)

### Commits

#### Fixes

- leave out seeds whose versions are all revoked, in both sources (fa843e09)

#### Other

- sdk: delete dead fromCallback actors and fix waitForDb's interval leak (c06683c6)

## 0.6.10 (2026-10-04)

### Commits

#### Other

- Fixing gas estimation. v0.6.10 (d5b161a1)

## 0.6.8 (2026-10-03)

### Commits

#### Fixes

- publish: attest list relations under one EAS name (55d6cbe2)

## 0.6.7 (2026-10-01)

_Also covers 0.6.4, 0.6.5, 0.6.6, published from commits in this range._

### Commits

#### Other

- Final edits (687d320b)
- Keep Node builtins and CJS keccak off the Seed browser graph. (3bc60ae1)

## 0.5.3 (2026-09-17)

_Also covers 0.5.2, published from commits in this range._

### Commits

#### Features

- share sync parse/canonical helpers and close related pickLatest gap (e5729faa)
- add local/remote/auto source adapters for Seed JSON reads (009fac0e)
- add Version changelog on getSeed via include options (4691fb6b)
- lift collection and item caching from feed (bd71aa60)
- add remote canonical Seed JSON package and rewire feed (65db70b6)
