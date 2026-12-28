# Architecture Decision Records

Short records of decisions that shape this repo: what we decided, why, and what it
costs us. They explain *why the code looks the way it does* to someone arriving later.
Design studies, plans, implementation logs and handoffs are working documents: keep them in
`docs/private/` (gitignored) while the work is open, and record the decisions they lead to here.
Public docs in `docs/` describe how things work for users and contributors.

## Index

| # | Decision | Status |
|---|---|---|
| [0001](0001-record-architecture-decisions.md) | Record architecture decisions | Accepted |
| [0002](0002-component-styling-tokens-and-injected-css.md) | Style exported components with `--seed-*` tokens and an injected stylesheet | Accepted |
| [0003](0003-icons-vendored-from-lucide.md) | Vendor Lucide icons instead of depending on an icon package | Accepted |
| [0004](0004-opfs-files-manager-behavior.md) | OPFSFilesManager: thumbnails, grouping, downloads, and deletes | Accepted |
| [0005](0005-shared-design-system.md) | A shared design system for exported UI | Proposed |
| [0006](0006-schema-scoped-seeds.md) | Schemas scope seeds on the client, not on-chain | Accepted (not implemented yet) |
| [0007](0007-ci-publishing-and-branch-prereleases.md) | Publish from CI with trusted publishing, and prerelease every branch | Accepted |
| [0008](0008-schema-names-on-eas.md) | One EAS name per property and model, matched loosely when reading | Accepted |
| [0009](0009-name-match-strictness.md) | A schema sets how strictly EAS names match its models and properties | Accepted |
| [0010](0010-number-encoding-on-eas.md) | Number properties are published as decimal strings | Accepted |
| [0011](0011-reading-a-seed-at-a-version.md) | Reading a seed at a version takes a time as well as a version uid | Accepted |
| [0012](0012-tabs-coordinate-through-web-locks.md) | Browser tabs coordinate through Web Locks and one leader tab | Accepted |
| [0013](0013-nextjs-browser-only-through-next-package.md) | Next.js support is browser-only, through `@seedprotocol/next` | Accepted |
| [0014](0014-entities-proxy-actor-context-id-caches.md) | Entity state lives in actor context behind reactive proxies; caches are keyed by stable id | Accepted |
| [0015](0015-database-reactivity-through-livequery.md) | Database reactivity goes through `BaseDb.liveQuery` | Accepted |
| [0016](0016-schema-changes-write-version-files.md) | Schema changes write a new version file; database rows change in place by id | Accepted |
| [0017](0017-mapping-headless-core-props-ui.md) | `@seedprotocol/mapping`: a headless core, a props-driven UI, and edges as the saved format | Accepted |
| [0018](0018-fixed-sdk-tables-no-runtime-codegen.md) | Fixed SDK tables and app schemas as rows; no runtime code generation | Accepted |
| [0019](0019-item-writes-through-an-outbox.md) | Item edits go through a durable outbox that the leader tab drains | Accepted |
| [0020](0020-entity-reactivity-through-a-change-log.md) | Loaded entities learn about row changes from one trigger-fed change log | Accepted |
| [0021](0021-clearing-a-property.md) | A property is cleared by attesting an empty value or by revoking its attestations | Accepted |
| [0022](0022-properties-may-reference-the-seed.md) | Readers can accept property attestations that reference the Seed | Proposed |
| [0023](0023-sealed-versions.md) | An owner can seal a Version; revoking a sealed value still removes it | Proposed |
| [0024](0024-raw-tcp-tunnel-mode.md) | gateway-hyper carries raw TCP as a second protocol, on its own key | Accepted |
| [0025](0025-gateway-neutral-html-links.md) | Published Html names one gateway; every Seed reader re-hosts its links | Accepted |
| [0026](0026-statement-and-blob-stores.md) | Seeds publish through statement and blob stores, and link across stores through proxy Seeds | Accepted (blob stores; no StatementStore code yet) |
| [0027](0027-publish-depends-on-wallet-interfaces.md) | Core publish depends on wallet interfaces and standard RPC, not vendor SDKs | Accepted |
| [0028](0028-reproducible-bag-format.md) | A reproducible bag's bytes are a versioned format | Accepted |
| [0029](0029-bag-anchor-attestation.md) | A bag is anchored by its own attestation on the Version | Accepted |
| [0030](0030-attestation-sends-are-journaled.md) | Attestation sends are journaled, and UserOps pin their nonce | Accepted |
| [0031](0031-archive-is-an-add-on-over-the-sdk.md) | Archive is an add-on over the SDK | Accepted |
| [0032](0032-ens-reads-live-in-query.md) | ENS reads live in query, behind its `ens` subpath | Accepted |
| [0033](0033-private-versions-encrypt-at-the-boundary.md) | Private Versions encrypt at the publish and read boundaries; access can only be withheld going forward | Accepted |
| [0034](0034-license-terms-and-terms-hash.md) | License terms are a closed ODRL profile identified by termsHash | Accepted |
| [0035](0035-any-wallet-registers-schemas.md) | Any wallet registers schemas; readers identify them by UID | Accepted |
| [0036](0036-a-publish-splits-across-transactions.md) | A publish too large for one transaction goes out in several, and a new publish replaces a parked one | Accepted |
| [0037](0037-pair-rules-live-in-query.md) | Attestation pair rules live in Query | Accepted |
| [0038](0038-an-open-tab-takes-over-a-closed-tabs-publish.md) | An open tab takes over a closed tab's publish | Accepted |
| [0039](0039-license-offers-in-force-by-content-time.md) | A license offer is an attestation on a Version, in force by content time | Accepted |
| [0040](0040-eoas-publish-through-a-seed-eip7702-delegate.md) | EOAs publish with multiPublish through a Seed EIP-7702 delegate | Accepted |
| [0041](0041-attestation-data-is-encoded-by-seedprotocol-eas.md) | Attestation data is encoded by @seedprotocol/eas | Accepted |
| [0042](0042-anyone-verifies-seed-content.md) | Anyone verifies Seed content with a standalone package | Accepted |
| [0043](0043-a-renamed-model-keeps-its-earlier-names.md) | A renamed model keeps its earlier names, and its items follow it locally | Proposed |

## Writing one

1. Copy [`template.md`](template.md) to `NNNN-short-title.md` with the next number.
2. Keep it to one decision. Link related ADRs instead of repeating them.
3. Start as **Proposed**. Change to **Accepted** when the decision is made, usually in
   the same change that implements it.
4. Don't rewrite accepted ADRs. To change a decision, write a new ADR and mark the old
   one **Superseded by NNNN**.
5. Add a row to the index above.
