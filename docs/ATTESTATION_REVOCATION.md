# Attestation Revocation (Unpublishing)

This guide covers revoking Seed attestations and related Version/metadata attestations on EAS, and the UX implications.

## Permanence

**Revocation is permanent.** EAS does not support unrevoking. Once revoked, attestations stay revoked on-chain. The content will no longer appear in EAS queries, feeds, or indexing.

## Use Case

Use revocation when a user no longer wants their Seed to appear in:

- EAS discovery queries
- Feeds and indexes
- Any public-facing views that filter by `revoked: false`

## API

### `item.unpublish()`

Revokes the Seed attestation and all Version and metadata attestations for the item. The Seed attestation goes first: a sync that runs between the batches then sees the seed revoked, and keeps the item's last values rather than reading its revoked properties as retracted.

```typescript
await item.unpublish()
```

**Requirements:**

- The item must be published (`item.seedUid` must be set)
- The caller must own the item (ownership is asserted before revocation)
- `initPublish()` from `@seedprotocol/publish` must have been called, or `PublishProvider` must be mounted with config (revocation uses the same wallet config)

**Throws:**

- `"Item is not published. Cannot unpublish."` if `!item.seedUid`
- `"Item has no schema UID. Cannot unpublish."` if `!item.schemaUid`
- `"Revocation is not configured. Call initPublish() from @seedprotocol/publish or ensure PublishProvider is mounted with config."` if the revoke executor is not set
- `"No wallet connected. Connect a wallet to revoke attestations."` if no wallet is connected
- `"Only the original attester can revoke attestations. Connect the wallet that published this item."` if the connected wallet is not the attester who created the attestation (EAS `AccessDenied`)
- `"Revocation not supported for items attested by the Seed executor module: …"` if the on-chain attester is the executor module. The executor has no revoke, so nobody can revoke these (prefer the ManagedAccount as attester; see [PUBLISH_AUTOMATION.md](./PUBLISH_AUTOMATION.md))
- `"Automation session keys cannot revoke attestations. …"` if the connected publish wallet is an automation session key. Revoking is owner-only

## Wallet and Attester

The revoke is sent by the registered publish wallet when its sender is the attester. That covers a
wallet that sends as the ManagedAccount from an admin it doesn't hold in-app, such as
`createManagedAccountTxSender` with a browser wallet's signer: it revokes through its own sender and the
in-app wallets aren't used.

When attestations were created by the ManagedAccount (in-app wallet, EIP4337), the SDK will attempt to use that wallet for revoke if the user is connected with a different wallet (e.g. EOA or modular account) that controls the same ManagedAccount. If the ManagedAccount wallet can be auto-connected, the revoke will succeed without the user switching wallets.

With **`useModularExecutor`**, publish sends `multiPublish` to the user’s **ManagedAccount** contract (the modular account signs the transaction). EAS records whatever address actually invoked `attest` / `multiAttest` on-chain (typically the ManagedAccount or its delegate path), not the standalone SeedProtocol deployment used only as the **ABI** for encoding `multiPublish`. Unpublish uses the same attester resolution as other ManagedAccount flows when the on-chain attester matches the managed account. Prefer keeping the **ManagedAccount** as the EAS attester. Revocation is owner-only: `multiRevoke` always goes to EAS from the publishing account, never through the executor module (which has no revoke), so automation session keys cannot revoke. Items whose EAS attester is the **executor module** cannot be revoked — see [PUBLISH_AUTOMATION.md](./PUBLISH_AUTOMATION.md).

## Local State

After revocation, the item's local state is updated:

- **`item.revokedAt`** – Unix timestamp when the attestations were revoked, or `undefined` if not revoked
- **`item.isRevoked`** – `true` if the item has been revoked

The `seedUid` is preserved. Revoked attestations remain on-chain but are marked as revoked; they no longer appear in discovery queries that filter by `revoked: false`.

The item's version rows (`versions`) and property rows (`metadata`) keep their values and get `revoked_at` (Unix seconds) for the attestations that were revoked.

### Latest version skips revoked versions

A revoked version is never a seed's "latest version" or "latest published version":

- `item.latestVersionUid` / `item.latestVersionLocalId`, and `latestVersionUid` / `latestVersionLocalId` on `getItemsData` / `getItemData` rows: the newest version row that isn't revoked, attested or a local draft.
- `publishedVersionUid` / `publishedVersionLocalId`, `getLatestPublishedVersionRow`, `getSeedPublishState().versionAttestationUid` and `getPublishPendingDiff().lastPublishedVersionUid`: the newest version with a valid EAS uid that isn't revoked.
- `lastVersionPublishedAt` is the newest attestation time among versions that aren't revoked.
- A publish of an item attaches new property attestations to the latest version that isn't revoked. When there is none, the payload asks for a new version (`versionUid` is zero).

So a seed whose newest version is revoked but an older one is live reports the older one. After a full unpublish (every version revoked), the item has no latest or published version: those fields are empty and `lastVersionPublishedAt` is unset. The item still loads with its last property values. `versionsCount` still counts every version row, revoked ones included, so the item stays in local lists while its seed isn't revoked. `item.unpublish()` refreshes `item.latestVersionUid` / `item.latestVersionLocalId` after it revokes. A local draft version newer than the revoked ones stays the latest version.

`getSeedPublishState().status` is still `onchain` for an unpublished seed, because its revoked attestations stay on-chain. Use its `revokedAt` (or `item.isRevoked`) to show the item as unpublished.

`@seedprotocol/query` follows the same rule in both sources. `queryBySchema`, `queryBySchemaForMonth` and `getSeed` (data) leave out a seed whose versions are all revoked, and they use the newest live version of a seed that has both live and revoked versions. To tell "every version revoked" from "no version", `assembleSeeds` asks the data source for revoked versions too, in the request that already fetches the seeds' versions (`getVersionsForSeeds(uids, { includeRevoked: true })`), and never uses them otherwise. The local source also drops such seeds before it pages, so its pages stay full. The remote source can only drop them after EAS has paged the seeds, so a remote page can hold fewer than `limit` items. Seeds with no version at all are unchanged: the remote source lists them with an empty `versionUid`, and the local source leaves them out.

Code that needs the revoked versions on purpose reads the version rows directly instead of these helpers. This includes collecting attestation UIDs to revoke (`getVersionsForSeedUid`), EAS sync bookkeeping, and stamping `revoked_at`.

### EAS sync

Sync fetches revoked attestations too and keeps local metadata on the canonical attestation per (version, property schema): the newest non-revoked one. When that attestation is later revoked, sync replaces the stored row with the next newest live attestation; when a newer one is published, it replaces the stored row. When every attestation of a property on a version is revoked, sync keeps the newest one with `metadata.revoked_at` set. On a revoked seed (an unpublished item) it keeps its value, so a revoked item synced to a new device still has its last values. On a live seed it is a retraction ([ADR 0021](./adr/0021-clearing-a-property.md)) and is stored with no value. Readers pick each property's value across versions by taking the newest row, revoked or not (local drafts included), so a property retracted on a newer version doesn't show an older version's value. Rows sync derives for ItemStorage properties from a `storage_transaction_id` attestation (marked by `metadata.derived_from_uid`, the attestation's uid) follow that attestation: they're removed when it stops being canonical and carry its `revoked_at`. They rank at that attestation's time and are published content, not local drafts: an edit of the property goes into a local draft row of its own. Seeds, versions and metadata record `revoked_at` from EAS `revocationTime`, for already-stored rows too. A stamp written by local unpublish (on the seed, its versions and its property rows) is kept until EAS reports a revocation time, which then replaces it: unpublish stamps only after its revoke transactions are mined and revocation is permanent, so EAS still reporting an attestation live means its index lags. Derived ItemStorage rows take their source row's stamp the same way and never lose one to a live report.

## Retracting one property

`property.clear({ retract: true })` revokes one property's attestations on the next Publish and leaves the seed live. See [PUBLISHING.md](./PUBLISHING.md#clearing-a-property). It goes to EAS from the attester the same way, so the same wallet rules apply.

## Republishing

To make content visible again, call `item.publish()` (with `@seedprotocol/publish` initialised, as for unpublish). This creates **new** attestations (a new `seedUid`). There is no "unrevoke" – republishing is a fresh publish.

When the item's seed is revoked (`seeds.revoked_at` set), the publish payload asks for a new seed (`seedUid` is zero) and a new version, and it attests every property, as a `new_version` publish does, because the new seed has no property attestations yet. `summarizePublishWork` counts the new seed and version. The local item stays the same item, with the same `seedLocalId`. After the publish:

- The `seeds` row takes the new uid, and its `revoked_at` and stored `attestation_raw` (which belonged to the old seed) are cleared.
- `item.seedUid` is the new uid, `item.revokedAt` is cleared (`item.isRevoked` is `false`), and the item instance cache's uid alias moves from the old uid to the new one.
- The new version attestation is recorded on the local draft version, or on a new version row when there is no draft. `item.latestVersionUid` / `item.latestVersionLocalId` and the published version helpers report it.
- The old version and property rows keep their old uids and `revoked_at`. They are history of the old seed. The new property attestations are newer, so readers take them, and EAS sync stores them.
- EAS sync still returns the old, revoked seed attestation. Sync matches it to this item through the old version rows (`versions.seed_uid`) and stores no seed row for it; its revocation doesn't touch the item's `revoked_at`.

Other items' relations to this item aren't rewritten. When a referring item is published, each relation, list member and image/file ref it attests is checked against the local seed it points at:

- A ref to a published, live seed attests that seed's current uid. A ref stored as the `seedLocalId` follows the item, and so does a ref stored as the old `seedUid` while this database still has the old version rows (they record the old uid), so the next publish of the referrer attests the new uid. On-chain, the referrer's earlier attestation still points at the old, revoked seed until then.
- A ref to a seed whose attestation is revoked (unpublished, not yet republished) stops the publish before anything is uploaded or attested: `getPublishPayload` and `validateItemForPublish` fail with `RelatedItemUnpublishedError` (validation code `related_item_unpublished`), whose `unpublishedRelatedItems` name each item (`propertyName`, `modelName`, `seedLocalId`, `seedUid`). Republish those items or remove the references. `summarizePublishWork` lists them in `unpublishedRelatedItems`, `getUnpublishedRelatedItems(item)` returns them, and the publish package's checking step fails with them before registering schemas.
- Refs already attested on the referrer and not attested again (a patch publish skips them) aren't checked; a `new_version` publish or a republish attests every ref and checks them all.
- A uid with no local seed (e.g. a server publishing on someone's behalf) is attested as is.

## Suggested UX

1. **Before revoking:** Show a confirmation dialog:
   - "This will permanently revoke your attestations. The item will no longer appear in feeds. You can republish later to create new attestations."

2. **After revocation:** Show "Revoked" or "Unpublished" state in the UI.

3. **Disable or hide:** Disable or hide the "Unpublish" action for items that are not published (`!item.seedUid`).

4. **Filtering:** All discovery and feed queries exclude revoked attestations by default (`revoked: false`). No extra client-side filtering is needed.

## Tool PublishedBy revoke

`item.unpublish()` revokes the **author’s** Seed / Version / property attestations only. It does **not** revoke a tool’s PublishedBy sidecar (different attester).

When a publishing tool mediates unpublish, call `revokePublishedBy({ wallet: toolWallet, uid })` from `@seedprotocol/publish` so allowlisted clients lose the live tool pointer. Revoked PublishedBy rows remain on-chain and can still be queried with `excludeRevoked: false` for historical reconstruction.

## Tool DomainOwnership revoke

`item.unpublish()` does **not** revoke a tool’s DomainOwnership attestation (different attester and schema). Call `revokeDomainOwnership({ wallet: toolWallet, uid })` from `@seedprotocol/publish` when a live RDAP recheck returns `likely_transferred` or when the tool withdraws the claim. See [DOMAIN_OWNERSHIP.md](./DOMAIN_OWNERSHIP.md).

## Related

- [Publishing.md](./PUBLISHING.md) – Publish flow, schema setup, and PublishedBy sidecar
- [DOMAIN_OWNERSHIP.md](./DOMAIN_OWNERSHIP.md) – Tool domain ownership sidecar (DNS TXT + RDAP + EAS)
- [getSeedsBySchemaName](../packages/sdk/src/eas.ts), [getSeedsFromSchemaUids](../packages/sdk/src/eas.ts), [getPublishedByFromEas](../packages/sdk/src/eas.ts) – EAS queries that exclude revoked by default
