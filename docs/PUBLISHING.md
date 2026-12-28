# Publishing

This guide covers the publish flow, schema setup, **publish modes** (incremental vs new Version), reading canonical values from EAS, and related APIs.

## Concepts: Seed, Version, and property attestations

- **Seed attestation** — Identifies the item (model type, etc.) on-chain.
- **Version attestation** — References the Seed (`refUID` = Seed UID). A Seed can have **many** Version attestations over time.
- **Property attestations** — Each encodes one field value; `refUID` is the **Version** UID they belong to.

You can publish **incremental** property updates on the **same** Version (patch mode), or create a **new** Version and re-attest properties so a full snapshot points at that Version (`new_version` mode).

## Publish flow (recommended)

Publishing needs the publish package (`@seedprotocol/publish`). The SDK prepares payloads but
does not upload or attest on its own: `item.publish(options)` hands the item to the executor
that `initPublish()` / `<PublishProvider config>` registers (`setPublishExecutor(publishItem)`),
and throws if none is registered. It resolves when the publish has finished and rejects if it
failed; attestation failures that wait for `PublishManager.retryAttestations` also reject, see
[Interrupted publishes](#interrupted-publishes).
`options` are the publish package's `CreatePublishOptions`.

When using the publish package with `ConnectButton` and its publish flow:

1. **ensureEasSchemasForItem** runs before `getPublishPayload`. It:
   - Registers the EAS schemas the publish attests under via the SchemaRegistry contract: each seed's model, the properties with a value (or an empty value that removes an earlier attestation), and `string storage_transaction_id` for a seed that uploads a file
   - Adds naming attestations so EASSCAN displays schemas with friendly names
   - Populates the SDK's schema map so `getPublishPayload` can resolve schema UIDs

2. **getPublishPayload** builds the attestation payload for the item and any related seeds.

   **Related drafts.** A publish carries along every draft item (no seed uid yet) reachable from the
   item through relation and list properties, at any depth, each with its full property set (its own
   relations, lists, files and Html-embedded images included). Already-published targets are
   attested by their current seed uid and not published again; a revoked target anywhere in the graph
   stops the publish with `RelatedItemUnpublishedError`. The graph is read once from the local rows
   (`getPublishGraph`): each seed's model definitions and the current row of each property, after
   pending edits are written. The payload, uploads (`getPublishUploadData`,
   `item.getPublishUploads`), `summarizePublishWork`, `summarizePublishUploads`, the Html passes and
   `ensureEasSchemasForItem` read that graph; none of them reads a loaded Item. In a cycle (A ↔ B, or a draft pointing back at the draft
   being published), a publish through the contract attests both sides, since the contract creates
   every seed of a transaction first (`getPublishPayload` option `backReferences: 'link'`); a cycle
   always goes out in one transaction, as step 3 describes. Direct EAS can only attest
   the uid of a seed created before the item, so there the reference back to the item still being
   walked is left out of this publish (`'defer'`, the default); it keeps no attestation uid, and the
   next publish of its item attests it with the target's uid.

3. The payload is sent to the publish contract (or direct EAS, depending on config).
   Direct EAS is used with `useDirectEas`, or when the publisher is an EOA (no bytecode). It
   attests one transaction per Seed and records each Seed as soon as it is attested. A smart
   account that is not deployed yet is refused rather than sent down this path: deploy it first,
   then publish.

   The publish contract takes a payload in one `multiPublish` transaction. It creates every Seed and
   Version first, then writes each new Seed uid into the properties that reference it
   (`propertiesToUpdate`: a relation, or one element of a list), then attests the properties.
   Before sending, `encodeMultiPublish` puts a placeholder in each of those slots and refuses a
   payload the contract would revert on, or one that still attests a draft's local id that no
   reference fills.

   A payload too large for one transaction goes out in several, in the same publish
   ([ADR 0036](adr/0036-a-publish-splits-across-transactions.md)). The requests are grouped into
   units: one request, or every request of one cycle of references, which is never split. Units
   keep the payload's referenced-first order, so a part only references parts sent before it. Each
   part is the longest run of leading units whose local gas estimate, with 30% headroom, is under
   `maxPublishGas` and whose calldata is under 120,000 bytes, shortened by bisection until the RPC
   gas estimate from the sending account, with the same headroom, is under the lower of
   `maxPublishGas` and the block gas limit. When that estimate can't be made, nothing is sent: the
   publish fails with `PublishGasError` `GAS_ESTIMATE_UNAVAILABLE`, keeps its uploads, and Retry
   estimates again. `PublishConfig.rpcTimeoutMs` gives a node that estimates slowly longer than
   viem's 10 seconds. A reference from a part to a later one is dropped from the earlier part's request.

   Once a part is recorded (step 4), its Seeds are published, so the payload is built again from
   the rows: it holds only what is left, and the relation slots of later parts hold the recorded
   Seed uids. The publish ends when the part holding the item has been recorded. An edit saved
   between parts to an item no part has sent yet goes out with it. An edit to an item an earlier
   part published waits until that item is published itself, since the payload doesn't include a
   published related item. Between parts a reader sees the earlier parts' Seeds
   published and the item not yet; if a part fails, those Seeds stay published and a retry, a
   restore or a new publish carries on with what is left. `snapshot.context.expectedPublishTransactions`
   says, after `checking`, how many parts the local estimate expects; the RPC estimates can raise
   it. `snapshot.context.partsSent` counts the parts of the publish recorded so far, including those
   an earlier try, or a waiting publish this one replaced, recorded, and `expectedParts` the parts it is expected to take in all: `partsSent`
   at `checking` plus `expectedPublishTransactions`, one more than `partsSent` when the parts outrun
   the estimate, and equal to `partsSent` once the item's part records. `useItemPublishStatus`
   returns both. `ManagedAccountPublishError` with code `PUBLISH_TOO_LARGE` now means one item, or one cycle,
   is too large for a transaction on its own; `checking` refuses it before anything is uploaded.

   Direct EAS attests requests in order, so a link must target its own request or a later one; it
   refuses a payload that doesn't (`ManagedAccountPublishError`, `PUBLISH_PREFLIGHT_FAILED`) before
   sending any attestation. `getPublishPayload` orders requests referenced-first, so its payloads
   never do this.

4. **Local recording.** Each request records its own seed, version and property attestation uids
   (`updateVersionUid`, `applyPropertyAttestationUidsFromPublish`). A request names the version row
   it was built from (`versionLocalId`) and each attestation the metadata row its value was read
   from (`_metadataLocalId`); recording updates exactly those rows, so an edit saved while the
   publish ran stays a pending draft. A relation or list-of-relation value that named seeds
   by local id is recorded as attested, the way an EAS sync stores it: the seed uid (relation) or a
   JSON array of seed uids in slot order (list, on its `<singular><Ref>Ids` row). The related seeds
   get their uids too, so local ids keep resolving to the same items.

You do not need to run schema setup yourself when using this flow.

## Domain ownership (tool sidecar)

To prove DNS control of a domain and seal a tool-attested EAS claim, see **[DOMAIN_OWNERSHIP.md](./DOMAIN_OWNERSHIP.md)** (`createDomainOwnershipChallenge` → TXT → `verifyAndAttestDomainOwnership`). That flow is separate from Seed/Version publish.

## Wallets

[PUBLISH_WALLETS.md](./PUBLISH_WALLETS.md) covers the wallet adapters, who sends each transaction, and using a ManagedAccount with your own bundler and paymaster.

## Publish automation (ManagedAccount grants)

To let an app publish/revoke on a user’s behalf with a revocable session key (without taking the user’s root key), see **[PUBLISH_AUTOMATION.md](./PUBLISH_AUTOMATION.md)**.

## Publish modes: `patch` vs `new_version`

Control this with **`publishMode`** when building payloads or starting publish.

| Mode | Behavior |
|------|------------|
| **`patch`** (default) | Only **pending** property changes (local edits not yet attested) are included. New property attestations use the **existing** Version UID. No new Version attestation. |
| **`new_version`** | Requires the item to already have a published **Seed** (`seedUid`). Forces a **new Version** attestation (referencing the same Seed), then emits property attestations for **all** publishable fields that have values, each referencing the **new** Version. Use for a deliberate “release” or full snapshot. |

### APIs

- **`Item.getPublishPayload(uploadedTransactions, { publishMode })`** — `publishMode` is optional; default is `patch`.
- **`@seedprotocol/publish`**: pass **`publishMode`** in **`CreatePublishOptions`** to **`PublishManager.createPublish`**, **`ensureSmartWalletThenPublish`**, etc.
- Optional UI: **`PublishModeButtons`** in `@seedprotocol/publish` for “Publish updates” vs “New version”.

### Validation

- **`new_version`** without a published Seed fails validation.
- **`new_version`** with **no** property attestations on the root item fails validation (you cannot mint an empty Version snapshot through this path).

### Limitations

- **`new_version`** only includes properties that have a **publishable value** in the payload pipeline (same rules as patch). An empty property is skipped unless it was attested before, in which case its removal is attested (see [Clearing a property](#clearing-a-property)); filling “every column” from DB for empty fields is not automatic.
- **`patch`** relies on local metadata: edited properties get new rows without an attestation `uid` until published.

## Pending changes (diff UI)

Use **`getPublishPendingDiff`** from `@seedprotocol/sdk` with `{ seedLocalId }` / `{ seedUid }` or an **`Item`**. It returns:

- **`pendingProperties`** — Properties whose latest local row has no attestation `uid` (unpublished edits), with optional **`previousPublishedValue`** when an older attested row exists, and a **`change`**: `'set'`, `'removed'` or `'retracted'`. An empty value with nothing on chain to remove is not listed, and neither is a value equal to the last published one: relations compare by the seed they name (a local id equals the seed's uid), lists member by member in order. “Latest” here is ordered by `COALESCE(attestation_created_at, created_at)` descending, then by `local_id` descending so ties are deterministic.
- **`lastPublishedVersionUid`** / **`lastVersionPublishedAt`** — From the local `versions` table when available.

An edit back to the published value leaves no draft: when the outbox applies it, the property's drafts are deleted and its attested row is current again, so publish leaves it out too ([ADR 0019](./adr/0019-item-writes-through-an-outbox.md)). The comparison is with the latest attested value, so after sync has stored a newer value, going back to the old one is still an edit. Publish records a version uid and its property uids in one transaction, before it reports success, so a read never sees the version published while its properties are not.

Use this to show “what will publish” or badges before calling publish.

## Clearing a property

`await property.clear()` removes a property's value and `await property.clear({ retract: true })` retracts it ([ADR 0021](./adr/0021-clearing-a-property.md)). Both show the property empty at once and resolve when the cleared row is stored. `setValue(null)` and `setValue('')` on an Image, File or Html property clear it too. The old image seed and file stay on the device, as when an image is replaced.

A **removal** publishes as an attestation of the EAS type's empty value, in `patch` and `new_version` mode: `''` for Text and Number, a zero `bytes32` for Image, File, Html, Json and Relation, `[]` for List. The property's history shows the removal, reads pinned to an earlier Version still see the old value, and assigning the old value again restores it. A property that was never attested publishes nothing.

A **retraction** attests nothing. After the attestations, Publish revokes every live attestation of the property on the Version of its newest live one (the current Version, unless the property was attested only on an earlier one), and every live attestation of it on other Versions that holds one of those values, from the seed's attester (state `revokingRetractedProperties`). An EOA publisher signs that as a second transaction. Reads of earlier Versions then stop showing the value. Revocation is permanent. A failed revocation leaves the publish in `retractionFailureRecoverable` (send `retry`), and the next Publish sends whatever is still live. Publish fails in `checking`, before attesting, when the wallet can't revoke: an automation session key, or a seed attested by the executor module.

Boolean and Date have no empty value. `clear()` without `retract` rejects with `ClearNotSupportedError`, and a published Boolean or Date with an empty draft fails publish validation with `publish_clear_unsupported`.

`summarizePublishWork` counts removals in `attestationCount` and retracted attestations in `revocationCount`. `getPendingRetractions({ seedLocalId, seedUid })` lists each retracted property and the attestations publish revokes for it.

Readers treat both as absent: query leaves the property out of the seed, EAS sync stores it with no value, and local reads show no value.

## Reading canonical values from EAS

**Rule:** For the same **Version** (`refUID`) and **schema** (`schemaId`), if multiple property attestations exist (e.g. after patch updates), the **canonical** value is the **newest** non-revoked attestation by **`timeCreated`**.

- **`getItemPropertiesFromEas`** returns **all** matching rows (may include duplicates per schema).
- Prefer **`getCanonicalItemPropertiesFromEas`** (same arguments as `getItemPropertiesFromEas`) for app/display code — it returns one attestation per `(refUID, schemaId)`.
- Alternatively, call **`pickLatestPropertyAttestationsByRefAndSchema`** on the result of `getItemPropertiesFromEas`.

Local DB reads typically resolve “latest per property” via metadata ordering; EAS-only code paths should use the canonical helpers above.

## EAS sync and local database

When the SDK syncs from EAS into SQLite, property rows are deduplicated to **canonical** attestations per Version/schema before insert, so the DB does not accumulate redundant rows for the same logical field from incremental publishes. If you need full attestation history, rely on chain indexers or archive queries rather than assuming every historical UID is stored locally.

## Verification after publish

The publish package’s verification step checks that each **expected schema** in the publish request appears on EAS for the target **Version** UID (after indexing). It does not require a specific attestation UID beyond schema presence.

## Interrupted publishes

Each attestation transaction commits a row to `publish_attempts` before it is sent, so a lost receipt,
a closed tab or a crash can't lead to a second send ([ADR 0030](adr/0030-attestation-sends-are-journaled.md)).
A row is open until it is recorded, reverted, or an error proves nothing went out. While one is open, a
send covering any seed in its requests fails with `AttestationAttemptOpenError` (code
`ATTESTATION_ATTEMPT_OPEN`), including a new
Publish and a publish of a related item alone. This also means a publish needs its database: with none,
the send is refused.

`PublishManager.retryAttestations(seedLocalId)` and a restored publish enter `reconcilingAttestations`
before anything can send:

| What it finds | What happens |
| --- | --- |
| Transaction landed | Recorded, nothing sent, and the publish carries on |
| Transaction reverted | The attempt closes and the publish sends again |
| UserOp with a pinned nonce that hasn't landed, in the run that sent it | Sent again under the same nonce, so only one can land |
| Anything else: no hash saved, no receipt, or another run's unlanded UserOp | Stops at `attestationOutcomeUnknown` |

`createManagedAccountTxSender`, `createPermissionlessTxSender` and the managed wallet from
`getManagedAccountWallet` pin the nonce, so a retry of the same run settles without a hash unless the
chain can't be read. A new run that meets another run's unlanded UserOp stops at
`attestationOutcomeUnknown`, because it doesn't have the same requests to send under that nonce. A custom `SeedTxSender` pins by setting `pinsNonceOn` and honouring
`SeedTxRequest.nonceKey`. Other senders, EOAs and browser wallets included, can stop there whenever the
hash was lost. A tab closed during a wallet prompt does this even if the author never signed.

The nonce key comes from the attempt, so it covers tries that share a database and an item. A host
whose tries don't, such as a server job that creates a new item per try, passes its own id as
`CreatePublishOptions.nonceKey`; see [Tries that don't share a database](PUBLISH_AUTOMATION.md#tries-that-dont-share-a-database).

A publish split across transactions (step 3 of the [publish flow](#publish-flow-recommended)) sends
each part as its own attempt, so each part has its own row and its own nonce key, and a part's
attempt is recorded before the next part claims one. A retry or restore that finds a part landed
records it and sends the rest. With a host `nonceKey`, the number of parts already sent is read from
the publish's recorded attempts, so a tab that reloads between parts goes on under the next part's
key. Each part clears its Seeds' co-publish rows as it records. The `createAttestations` output
(`easPayload`, and `publishedBatch` in the context) holds the parts the finishing try recorded; a
publish that went on from parts recorded by an earlier try leaves those out.

### A service that doesn't respond

A request in a publish that gets no response at all (the connection fails, is dropped or times out,
with no HTTP status) throws `PublishServiceUnreachableError` with the original error as `cause`.
Its `code` says which service:

| `code` | Service | Thrown by |
| --- | --- | --- |
| `BUNDLER_UNREACHABLE` | The ERC-4337 bundler | The EIP-7702 and ManagedAccount senders, and a send through a thirdweb account |
| `RPC_UNREACHABLE` | The publish chain's RPC | The same senders, for the reads a UserOp needs, and `waitForPublishReceipt` |
| `UPLOAD_SERVICE_UNREACHABLE` | The upload API's batch route | The Arweave blob store's upload |

`url` is the address that didn't respond, with user info, query values named like a key, secret,
token, auth or client, and path segments or host labels of 20 or more letters, digits, `-` or `_`
(API keys, thirdweb client ids) replaced by `REDACTED`. `userOpSent` says whether the bundler had
taken the UserOp: `false` when the failure came before `eth_sendUserOperation`, so the attempt closes
as not sent and Retry sends again without a chain read; `true` when it came while waiting for the
receipt; `undefined` when Seed can't tell. With `true` or `undefined` the attempt stays open, and Retry
reads the chain before it sends. A service that answers with an error, a 5xx included, keeps the error
it gave, and a paymaster with no response is `PublishGasError` `SPONSOR_UNREACHABLE` as before.

`waitForPublishReceipt`, the wait for a publish transaction's receipt, throws `RPC_UNREACHABLE` with
`userOpSent` `undefined` once a request to the RPC has gone unanswered for three times
`PublishConfig.rpcTimeoutMs` (30 seconds at viem's default of 10,000) with no response to any request
since. A receipt the RPC answers as not found yet keeps the wait going, up to viem's 180 second
timeout. The transaction may still land, so the attempt stays open and Retry reads the chain first.

thirdweb's `sendTransaction` estimates, sends and waits for the receipt in one call, so through a
thirdweb account `userOpSent` is `undefined`. When that call fails as `fetch` does with no response,
Seed sends `eth_chainId` once to the chain RPC and then to the bundler
(`PublishConfig.thirdweb.bundlerUrl`, else thirdweb's for the chain), each with a 5 second limit, and
codes the first that gets no response. When both answer, the original error is rethrown uncoded. A
gas estimate the publish chain client can't make stays `PublishGasError` `GAS_ESTIMATE_UNAVAILABLE`.

The run saves `code` as the row's `errorCode`, and `url` and `userOpSent` as JSON in the
`publish_processes` column `error_service` (`latestRecord.errorService` from `useItemPublishStatus`), so
a restored run reads the same as a live one. `isPublishServiceUnreachableError(error)` also matches
the JSON form of the error a restored run holds in `snapshot.context.error`:

```typescript
const { latestRecord } = useItemPublishStatus(seedLocalId)
if (latestRecord?.errorCode === 'BUNDLER_UNREACHABLE' && latestRecord.errorService) {
  const { url, userOpSent } = JSON.parse(latestRecord.errorService) as { url: string; userOpSent?: boolean }
}
```

Show `attestationOutcomeUnknown` to the author, since Publishing again is refused until it settles.
`describePublishRun` gives it `awaitingRetry: true`, `item.publish` rejects, and
`snapshot.context.error` is an `AttestationOutcomeUnknownError` (code `ATTESTATION_OUTCOME_UNKNOWN`)
with `attemptId`, `transactionHash` and `reason`: `pinnedNotLanded` (another run's pinned UserOp
hasn't landed), `noEvidence` (no hash and no pin) or `chainUnreadable` (the receipt, the nonce or the
UserOp logs couldn't be read).
`retryAttestations` looks again and never sends blind. To settle it:

```typescript
// The author found the transaction: read and record it
await PublishManager.resolveAttestationAttempt(seedLocalId, { txHash })

// Give the attempt up and send again. If it did land, this attests a second time.
await PublishManager.resolveAttestationAttempt(seedLocalId, { resend: true })
```

`resolveAttestationAttempt` retries only a publish that runs in this tab. With no run it updates the
attempt, and the next publish reconciles from it.

To settle a seed's open attempts with no run, after a reload for example, call
`PublishManager.settleAttestationAttempt(seedLocalId, publisherAddress)`. It reads the chain as a retry
does, records a landed transaction with `publisherAddress` on its rows, closes a reverted one, and never
sends. It resolves `{ status: 'settled' }` once no attempt is open, `{ status: 'unknown', attempt, reason }`
for one it can't settle (with the same `reason` values as above), or `{ status: 'running' }` without
reading anything while a publish of the seed runs or waits in this tab, or another tab holds its lock;
`retryAttestations` settles it there. It waits for `PublishManager.ready()` first, so a publish that
restore brings back counts as running.

A publish waiting in `attestationFailureRecoverable`, `attestationFailureRecoverableDirectToEas` or
`attestationOutcomeUnknown` ends with `PublishManager.giveUpPublish(seedLocalId)`. It goes to `failure`
with its error kept, so the row reads `failed` with `errorCode`, where `stopPublish` records
`interrupted` and clears the error. While an attempt is open it doesn't end: it passes through
`checkingGiveUp` and goes back to the state it came from, since a send that may still land must not be
hidden. It then logs a warning naming the open attempt and what settles it. From
`attestationOutcomeUnknown` that is `resolveAttestationAttempt` with the transaction hash, or
`{ resend: true }`, which sends again; `settleAttestationAttempt` refuses while the run waits. From the
other two states, `retryAttestations` settles the attempt and a second `giveUpPublish` ends the run.
Read `PublishManager.query(seedLocalId)` to see which happened. A publish saved during that check is
restored in the state it came from.

Nothing goes to `failure` on its own. `isRepeatingAttestationError(error)` is true for errors that come
back on every retry until something outside the publish changes: `PublishNonceKeyError`,
`PublishChainConfigError`, and `ManagedAccountPublishError` with `PUBLISH_PREFLIGHT_FAILED`,
`PUBLISH_TOO_LARGE`, `MULTI_PUBLISH_NOT_ROUTED`, `USEROP_REVERTED`, `USEROP_FAILED_NO_REASON`,
`MANAGED_ACCOUNT_NOT_DEPLOYED` or `EXECUTOR_MODULE_NOT_INSTALLED`. A host can offer giving up first for
these. A retry can still succeed after the author deploys the account, installs the module or adds
funds.

Publishing a seed whose publish waits in `attestationFailureRecoverable` or
`attestationFailureRecoverableDirectToEas` in this tab, with no open attempt, replaces that publish:
it is stopped and recorded `interrupted`, as `stopPublish` does, and the new publish starts. The new
publish reuses an upload of the old one when its property and content hash match and the blob store
still holds it; anything else, such as a file edited since, uploads again. It also takes the old
publish's `nonceKey`, unless the host passes its own, and with it the parts sent under that key, so a
split publish sends its next part under the next part's key. A different key, or none, starts at
part 1. If the old publish was retried after Publish found it waiting, it keeps running and Publish
gives `already_publishing`. A Publish sent while restore is running waits for it, so a waiting
publish that restore brings back is replaced too. While an attempt for the seed is open, in any
state, Publishing again starts nothing: `startPublish` and `ensureWalletThenPublish` return
`{ outcome: 'attempt_open' }`, `item.publish` rejects naming `retryAttestations`, and
`PublishManager.createPublish` resolves `undefined`. Settle the attempt with `retryAttestations`,
`settleAttestationAttempt` or `resolveAttestationAttempt` first. `PublishManager.publishBlocker(seedLocalId)`
says which applies: `'none'`, `'running'`, `'parked'`, `'attempt_open'`, or, for a publish another tab
holds, `'parked_in_other_tab'` or `'running_in_other_tab'`. A publish in any other
state still gives `already_publishing`, as does one another tab runs. A publish that `stopPublish` or
`stopAll` reaches before its run starts gives `{ outcome: 'stopped' }`, and `item.publish` rejects
saying it was stopped. A publish another tab holds
parked after a failed attestation gives `{ outcome: 'parked_in_other_tab' }` and `item.publish` rejects
saying so; retry it in that tab.

Restoring in-progress publishes is reported, since a publish that wasn't restored has no process to
retry. `PublishManager.getRestoreStatus()` returns `outcome`, one of `pending`, `restored`, `dbNotReady`
or `failed`, and `onRestoreStatus(listener)` calls back when it changes. `dbNotReady` restores by itself
when the database arrives. `failed` holds `error` and isn't tried again until the next load.
`unreadableSeedLocalIds` lists saved publishes that couldn't be parsed; their rows stay `in_progress`.

A publish is restored, at load or by another tab, only once the registered publish wallet publishes
as the address the publish runs as (the row's `context.address`). Until then its row stays
`in_progress` and nothing runs it; a page that restores before its wallet reconnects resumes its
publishes when `setPublishWallet` registers that wallet.

A running publish attests with the registered wallet only while it publishes as that address. If the
account changes partway (without `PublishManager.stopAll()`), or `retryAttestations` runs with no
wallet registered, nothing is sent: the run stops at the attestation step with its row `in_progress`,
`publishLockHolder` answers `'none'`, and the publish resumes, reconciling first, once a wallet that
publishes as the address registers. A wallet passed to `createPublish` or `retryAttestations` is used as
given, and `retryAttestations(seedLocalId)` with no account keeps the run's wallet rather than picking
up the registered one.

A publish whose tab closes doesn't wait for a reload: an open tab of the app whose wallet publishes as
that address takes it over and resumes it the same way. See [Multiple tabs](MULTI_TAB.md).

## Bytes uploaded

A publish reports how many bytes it uploaded: the sum of its data items as sent, each with its
signature and tags, attachments included. Read `snapshot.context.uploadedBytes` from the run, or the
`uploaded_bytes` column of its `publish_processes` row (`latestRecord.uploadedBytes` from
`useItemPublishStatus`):

```ts
const run = await PublishManager.createPublish(post, address, wallet, { nonceKey })
if (run) {
  await waitForPublishActor(run, post.seedLocalId)
  const { uploadedBytes } = run.getSnapshot().context
}
```

After `item.publish()`, `PublishManager.query(seedLocalId)?.context.uploadedBytes` has it until the
page or process ends.

The total is set once the uploads are done, before attesting, so a publish split across transactions
has one total for all its parts. It is `0` when there was nothing to upload. It also counts the
uploads of:

- the publish it resumed, after a reload or from a closed tab
- the waiting publish it replaced
- the item's earlier runs under the same `nonceKey`, read from their `publish_processes` rows, so a
  run whose row was deleted or is in another database isn't counted

Each data item counts once, however many runs used it. A file signed and sent again is a second data
item, and both count. An upload step that failed or was cut off adds nothing, even if the upload API
had taken some of its items. A publish that fails before its uploads are done has no total.

The total is `null`, rather than too low, when a size isn't known: the app's `signDataItems` did the
upload, the blob store's `prepare` returns no `sizes`, or a run it counts was saved by a version
without this field. `ipfsMirror` gives the wrapped store's sizes, without the IPFS copies, and
`ipfsBlobStore` gives none.

## Resuming a publish on a server

A server host that publishes under its own `nonceKey` and restarts between tries, or ends a try that
runs too long, can finish a split publish from the next try, as long as every try of a job uses the
same Seed database. Parts are matched to the database's rows: the next part's key comes from the
`publish_attempts` rows recorded under the job's key, and the Seeds earlier parts published are
referenced by uid instead of being sent again. A try on a new database finds part 1's key spent with
no row to explain it and fails with `PublishNonceKeyError` `NONCE_KEY_SPENT`.

Keep the database in a directory named for the job (`filesDir`), from the first try until the job
succeeds or is given up. Each process of a try then does this, in this order:

```ts
import { client, Item } from '@seedprotocol/sdk'
import { initPublish, PublishManager, setPublishWallet } from '@seedprotocol/publish'

initPublish({ ...publishConfig, dataItemSigner: dataItemWallet.signer, onPublished })
await client.init({ config: { filesDir: `jobs/${jobId}/seed`, schema } })
// Restore waits for a wallet that publishes as the run's address.
await setPublishWallet(onChainWallet)
// Node doesn't start the publish manager on its own; this runs restore.
await PublishManager.ready()

if (!PublishManager.getPublish(postLocalId)) {
  // The item the first try created, found again: a new item would be a new Seed.
  const post = await Item.find({ seedLocalId: postLocalId })
  if (!(post instanceof Item)) throw new Error(`Job ${jobId}: item ${postLocalId} isn't in its database`)
  await PublishManager.createPublish(post, managedAddress, onChainWallet, { nonceKey: `job:${jobId}` })
}
```

Save the item's `seedLocalId` with the job on the first try, which creates it.

`dataItemSigner` and `onPublished` go in the config because a saved publish keeps no functions: a run
that restore brings back signs its uploads with `PublishConfig.dataItemSigner` and calls
`PublishConfig.onPublished`, never the ones an earlier process passed to `createPublish`. Without the
wallet registered, restore leaves the run's row `in_progress` and nothing runs it.

What the try finds depends on how the last one ended:

- **The process ended during attestation.** Restore brings the run back, reads a part it left open
  from the chain, and sends the parts left. `PublishManager.getPublish` returns it; wait for it to finish
  rather than starting another (`createPublish` resolves `undefined` while it runs, and
  `publishBlocker` says `'running'`).
- **The host stopped the run** (`PublishManager.stopPublish`). Its row is `interrupted` and restore
  leaves it. The host can call it before `PublishManager.ready()` resolves: restore then leaves the
  run, and a `createPublish` of the item still starting resolves `undefined`. `stopPublish` returns
  before the row is written; `await client.stop()` waits for it, so end the process only after that. `createPublish` with the same `nonceKey` starts a run whose
  `checking` counts the parts recorded under the key, uploads again what no part has published, and
  sends the next part under the next part's key.
- **A part failed and the run waits for a retry.** Restore brings it back waiting, and `createPublish`
  replaces it, reusing its uploads.
- **A part was sent and not settled.** A restored run that can't read the part from the chain stops at
  `attestationOutcomeUnknown`, and `createPublish` resolves `undefined` while the attempt is open.
  `retryAttestations` settles it for a run in this process, `settleAttestationAttempt` with none (see
  [Interrupted publishes](#interrupted-publishes)).

`onPublished`'s `attestationUids` lists every part's uids, those an earlier try recorded included.
While a try runs, `snapshot.context.partsSent` rises as parts record, so a host can extend its wait
while parts are landing; `expectedParts` is the total expected.

`findPublishByNonceKey` reads what landed under a key from EntryPoint, with no local rows. With the
database kept it isn't needed to resume. It is still how a host checks a job whose database is lost,
or whose first try ran on another machine: its `parts` say what is on chain, and the Seeds it lists
can't be continued from a new database.

## Arweave upload tags

Optional metadata tags (e.g. `App-Name`) are merged into each Arweave upload **after** `Content-SHA-256` and `Content-Type`.

Publish builds its uploads with the SDK's `getPublishUploadData`. `item.getPublishUploads()` is for callers who build L1 transactions themselves: it makes each of the same uploads into an unsigned transaction, with the same bytes and tags. **`Content-SHA-256`** is the lowercase hex **SHA-256** of the uploaded bytes (`getContentSha256`). SDK 0.7.2 and earlier wrote a SHA3-256 digest under that tag on the L1 transaction path; to check a tag value read from Arweave against bytes, use `contentSha256TagMatches`, which accepts both. During files download the SDK looks up these tags in one batched GraphQL request and verifies the downloaded bytes against them: a gateway serving bytes that don't match is skipped for the next one, a transaction no gateway serves matching bytes for is not saved (and is retried on a later run), and only a verified value is copied into `metadata.content_hash`. A transaction without the tag (older uploads, or one not indexed yet) is downloaded unverified.

### With `@seedprotocol/publish`

- Set **`arweaveUploadTags`** on **`initPublish` / `PublishProvider` config** for app-wide defaults.
- Pass **`arweaveUploadTags`** in **`CreatePublishOptions`** when calling **`PublishManager.createPublish`** (or equivalent) for tags that apply only to that run.

**Merge order:** `[...config.arweaveUploadTags, ...createPublishOptions.arweaveUploadTags]` — Seed content tags always come first, then config, then per-publish.

**`signDataItems`:** your callback signs and uploads each entry; publish only records the ids it returns. Each entry includes **`upload.tags`**, the full list to attach when building the DataItem. Use that array rather than re-deriving tags from hash/type alone.

**Direct SDK:** call **`item.getPublishUploads({ arweaveUploadTags: [...] })`**, or import **`getPublishUploadData`** from `@seedprotocol/sdk` and call it with the item and the same options object. Neither reads the publish config, so pass every tag you want.

Very large tag sets can exceed Arweave limits and fail at transaction or DataItem creation.

## Html: embedded images and property references

Publish uploads an item's Html in two phases when the Html points at files published with it:
phase 1 uploads everything else, the Html files are rewritten on disk with the resulting Arweave
gateway URLs, then phase 2 uploads the Html.

- **`data:image/...;base64,...` in `<img src>`** (policy `materialize`, the default): each image
  becomes an Image seed uploaded in phase 1, and its `src` is rewritten to its URL. Until the
  upload, the image's bytes are kept in the images folder as `<seed local id>.<extension>`. Policy
  `preserve` leaves data URIs in place.
- **`seed:property/<name>`** as the whole value of a `src`, `href` or `poster` attribute: the URL of
  the same item's `<name>` property, which must be an Image, File or Json property (or a relation
  to one) with a value. It becomes the URL of that property's phase-1 upload, or, when the property's
  file is not uploaded in this publish, of the transaction it was published with. This lets Html show
  a file published alongside it without embedding it a second time:

  ```html
  <img class="u-featured" src="seed:property/featureImage">
  ```

  A placeholder naming a missing, non-storage or empty property fails the publish before anything
  is uploaded (`HtmlSeedPropertyRefError`). Placeholders are resolved under either data URI policy.

The rewrite changes only those attribute values: the rest of the Html is kept byte for byte (it is
not re-serialized), so the sealed Html is what the app wrote. The rewritten file replaces the local
Html, so a placeholder is gone after the first publish; an app that wants to keep it should rebuild
the Html before each publish.

## Custom publish flows

If you call `item.getPublishPayload(uploadedTransactions)` directly (without the publish package):

- You **must** ensure EAS schemas exist and have naming attestations before calling.
- The publish package's `ensureEasSchemasForItem` handles this when using its flow.
- For custom flows: run schema setup (register schemas + add naming attestations) before `getPublishPayload`, or integrate with the publish package's flow.

## Schema setup

EAS schemas must be:

1. **Registered** on-chain via the SchemaRegistry contract
2. **Named** via a naming attestation (Schema #1) so EASSCAN displays them

If a schema is registered but has no naming attestation, attestations will work but EASSCAN will not show a friendly name. The publish package's `ensureEasSchemasForItem` handles both steps.

Property `dataType` values are matched case-insensitively (`html` and `Html` both use the `bytes32` schema). Automation session keys cannot register or name schemas. If a schema is missing, unattended publish fails before the UserOp with `EasSchemasNotRegisteredError`. Register a model's schemas ahead of time, with no item, by calling `ensureEasSchemasForModels` with the owner ManagedAccount wallet. See [PUBLISH_AUTOMATION.md](./PUBLISH_AUTOMATION.md).

## Tool PublishedBy sidecar

Publishing tools (e.g. Permapress) can seal a **PublishedBy** attestation from a **tool-controlled wallet** after the author’s Seed/Version/property batch lands. This is a sidecar claim — not part of the author’s `multiPublish` / direct EAS batch — so ownership and revoke for the Seed stay with the author.

### Schema

Named `seedprotocol.publishedBy` (revocable):

```text
bytes32 seedUid, bytes32 versionUid, bytes32[] attestationUids, bytes32 batchHash, string toolName, string toolVersion
```

`refUID` is the Seed UID. Callers choose a payload mode at attest time:

| Mode | On-chain `attestationUids` | `batchHash` |
|------|----------------------------|-------------|
| **`uids`** | Full list from the publish batch | Always set to `hashPublishedByBatch(sortedUids)` (override allowed) |
| **`hash`** | Empty array | Required; keep the full UID list off-chain and verify with `verifyPublishedByBatch` |

### APIs (`@seedprotocol/publish`)

- `ensurePublishedBySchema(wallet)` — register + name once
- `attestPublishedBy({ wallet, seedUid, versionUid, toolName, toolVersion, mode: 'uids' \| 'hash', ... })`
- `revokePublishedBy({ wallet, uid })` — tool attester only
- `hashPublishedByBatch` / `collectPublishedBatch` / `getPublishedBySchemaUid`

### `onPublished` hook

Pass `onPublished` on `initPublish` config or `CreatePublishOptions`. When the publish machine reaches success, it invokes the callback with `{ seedLocalId, seedUid, versionUid, attestationUids }`. Tool backends should call `attestPublishedBy` from operator-controlled infra (do not embed the tool private key in the browser).

```ts
import {
  initPublish,
  attestPublishedBy,
  hashPublishedByBatch,
} from '@seedprotocol/publish'

initPublish({
  uploadApiBaseUrl: '...',
  onPublished: async ({ seedUid, versionUid, attestationUids }) => {
    // Run on a server with the tool wallet:
    await attestPublishedBy({
      wallet: toolWallet,
      seedUid,
      versionUid,
      toolName: 'Permapress',
      toolVersion: '1.0.0',
      mode: 'uids',
      attestationUids,
    })
    // Or hash-only:
    // mode: 'hash', batchHash: hashPublishedByBatch(attestationUids)
  },
})
```

### Reads (`@seedprotocol/eas` / `@seedprotocol/sdk`)

- `getPublishedByFromEas({ toolAddresses, refUIDs?, schemaUid?, excludeRevoked })`
- `decodePublishedByData(decodedDataJson)` / `verifyPublishedByBatch({ attestationUids, batchHash })`

Allowlist clients: filter non-revoked PublishedBy rows by the known tool attester, then treat only the listed UIDs (or a matching `batchHash`) as tool-endorsed — later author patches outside that batch are not covered.

## Inclusion and Staff halves

An Inclusion puts a post in a publication; Staff names an identity in a publication. Both need the two sides to agree, so each side attests its own half under the same schema, and either side ends the pair by revoking its half. Which half a record is follows from its attester.

| Schema | Definition | Half | Attested by | `refUID` |
|--------|------------|------|-------------|----------|
| `seedprotocol.inclusion` | `bytes32 publication,bytes32 post,bytes32 version` | author | the post seed's attester; `version` is zero | the owner half it answers, or zero (an offer) |
| | | owner | the publication seed's attester; `version` is the Version of the post it pins | the author half it answers or updates, or zero (an ask) |
| `seedprotocol.staff` | `bytes32 publication,bytes32 identity` | owner | the publication seed's attester | zero (an ask) |
| | | person | the identity seed's attester | the owner half it answers |

Both are revocable with the zero resolver; `INCLUSION_SCHEMA_UID` and `STAFF_SCHEMA_UID` in `@seedprotocol/eas` are the same on every chain. Every half's `recipient` is the attester of the other side's seed, so a party's waiting halves can be found by recipient.

### APIs (`@seedprotocol/publish`)

- `ensureInclusionSchema(wallet)` / `ensureStaffSchema(wallet)`: register and name the schema once per chain, from any wallet that isn't a session key.
- `attestInclusionHalf({ wallet, half: 'author', publicationUid, postUid, refUid? })`
- `attestInclusionHalf({ wallet, half: 'owner', publicationUid, postUid, versionUid, refUid? })`
- `attestStaffHalf({ wallet, half: 'owner', publicationUid, identityUid })`
- `attestStaffHalf({ wallet, half: 'person', publicationUid, identityUid, refUid })`
- `revokeInclusionHalf({ wallet, uid })` / `revokeStaffHalf({ wallet, uid })`: only the half's attester can revoke it.

The attest helpers read the seeds, the Version and the referenced half from the chain, and refuse before sending when:

- the wallet doesn't send as the half's attester (an automation session key never does: send a ManagedAccount's half from the account itself);
- both seeds have the same attester;
- `versionUid` isn't a live Version of the post by the post seed's attester;
- `refUid` isn't a live half of the same schema by the other side's attester, naming the same seeds.

A missing schema throws `PairSchemaNotRegisteredError`. Each helper resolves to `{ uid, schemaUid, recipient, refUid }`.

To read which pairs are live, use `getInclusions`, `inclusionsForPosts`, `getStaff` and `mastheadsForIdentity` from `@seedprotocol/query`, which apply the pair rules; `pendingFor` lists the offers and asks still waiting on an answer ([its README](../packages/query/README.md#publications-getinclusions-getstaff-pendingfor)).

## Claims of stand-ins

A publication can publish under a stand-in: an identity seed its owner attests for someone who has no identity of their own yet. That person later claims the stand-in for their own identity. Posts that name the stand-in aren't republished; hosts read the claim and show the identity that holds it.

| Schema | Fields | Attester | `refUID` | `recipient` |
| --- | --- | --- | --- | --- |
| `seedprotocol.claimAsk` | `address key` | the stand-in seed's attester | the stand-in | zero |
| `seedprotocol.claim` | `bytes32 identity,bytes key_signature` | the identity seed's attester | the Ask, or the stand-in (below) | the stand-in seed's attester |

Both are revocable with the zero resolver; `CLAIM_ASK_SCHEMA_UID` and `CLAIM_SCHEMA_UID` in `@seedprotocol/eas` are the same on every chain.

An Ask is public, so the Ask alone can't authorise a Claim. `attestClaimAsk` makes a one-off key, records its address in the Ask, and returns its private key as `askKey`. Put the key only in the link you send the contributor, after the `#`, so no host receives it. `attestClaim` signs `claimKeyDigest({ askUid, identityUid, attester })` (keccak256 of the packed Ask uid, identity uid and the Claim's attester) with that key as an EIP-191 personal message. The signature names the Claim's attester, so someone who copies a pending Claim can't reuse it.

```typescript
import { attestClaim, attestClaimAsk, ensureClaimSchemas, revokeClaim, revokeClaimAsk } from '@seedprotocol/publish'

await ensureClaimSchemas(wallet) // once per chain, from any wallet that isn't a session key

// The publication's owner, from the stand-in seed's attester:
const { uid: askUid, askKey } = await attestClaimAsk({ wallet: ownerWallet, standInUid })
const link = `https://example.com/claim/${askUid}#${askKey}`

// The contributor, from their identity seed's attester:
await attestClaim({ wallet: contributorWallet, identityUid, askUid, askKey })

// The owner claiming a stand-in for an identity of their own needs no Ask or key:
await attestClaim({ wallet: ownerWallet, identityUid: ownIdentityUid, standInUid })
```

Either side ends a claim by revoking its own attestation: the owner with `revokeClaimAsk({ wallet, uid: askUid })`, which also cancels an unanswered Ask, and the contributor with `revokeClaim({ wallet, uid })`. To claim again, the owner makes a new Ask with a new link.

The helpers read the seeds and the Ask from the chain and refuse before sending when the wallet isn't the attester the table names (an automation session key never is), a seed isn't a live Seed, the Ask isn't a live claim Ask by the stand-in seed's attester, or `askKey` isn't the Ask's key. `attestClaim` also asks the EAS indexer for the Claims on the Ask and refuses when one is already signed with `askKey`, revoked or not, since a link works once; when the indexer can't be read it logs a warning and sends. Only the stand-in's own attester can claim it without an Ask. A missing schema throws `ClaimSchemaNotRegisteredError`.

To read who holds a stand-in, use `getClaims` and `claimsByIdentity` from `@seedprotocol/query`, which apply the claim rules ([its README](../packages/query/README.md#claims-getclaims-claimsbyidentity)).

## Revoking (Unpublishing)

To revoke attestations and remove an item from feeds and discovery, call `item.unpublish()`. Revocation is permanent; see [ATTESTATION_REVOCATION.md](./ATTESTATION_REVOCATION.md) for permanence, UX guidance, and republishing.
