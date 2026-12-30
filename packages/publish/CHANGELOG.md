# Changelog

All notable changes to this project will be documented in this file.

## 0.8.7 (2026-12-30)

#### Breaking

- **Breaking:** `ensureEip7702ModularAccountReady` and `PublishConfig.autoDeployEip7702ModularAccount` are removed. Publishing no longer called the function, and nothing else read the option. Delete the option from the config. `Eip7702ModularAccountPublishError` and its codes stay.
- **Breaking:** `@seedprotocol/publish/thirdweb` no longer exports `getConnectedModularAccount`; call `getConnectedAccount`, which it was a second name for. `asSeedSignerFromThirdweb` is gone too: use `asThirdwebPublishWallet(account).signer`.
- **Breaking:** `@seedprotocol/publish/thirdweb` no longer exports `useLocalWalletAccount`, which always returned null, or `useActiveSmartWalletContract`, `ExternalWalletsForDeploy`, `wallets` and `appMetadata`, which nothing in the package used.
- **Breaking:** A `started` result of `ensureWalletThenPublish` and `ensureSmartWalletThenPublish` has no `started` promise, and the `PublishStarted` type is removed. Use the result's `publish`. The outcome is still `'started'`.
- **Breaking:** `ensureWalletThenPublish` and `ensureSmartWalletThenPublish` return a new outcome, `{ outcome: 'stopped' }`, when `stopPublish` or `stopAll` was called before the run started, and `item.publish` rejects with "was stopped before it started". Both used to report `already_publishing`. Add the case to an exhaustive switch.
- **Breaking:** `attestClaimAsk` and `attestClaim` refuse a stand-in or identity that is a live attestation but not a Seed, and `attestClaim` refuses an Ask that its key has already signed a Claim on, revoked or not. Readers ignore such Claims, so they were paid for and never counted. When the EAS indexer can't be read, the second check is skipped with a `console.warn`.
- **Breaking:** `getConnectedAccount` throws with EIP-7702 in-app wallets on a local chain, with an error that says to set `thirdweb.modularWalletMode` to `'EOA'`. It returned null, as if no wallet were connected.

#### Features

- `publishSessionFromThirdwebWallet(wallet, config)` from `@seedprotocol/publish/thirdweb` returns the session `ConnectButton` registers for a Thirdweb wallet, so an app with its own connect button can pass the same one to `setPublishWallet`.
- `@seedprotocol/publish/thirdweb` exports `syncPublishInAppAuthToken`, which copies the in-app auth token between thirdweb's default localStorage key and the one publish wallets read, and `userChosePublishWalletDisconnect`, which says whether the user disconnected in this tab session.

#### Fixes

- `getConnectedAccount`, the automation helpers on `/thirdweb` and `ConnectButton`'s retry after a reload find an in-app session whose token is only under thirdweb's default localStorage key. Called before anything had copied the token, they found no wallet.
- With EIP-7702 in-app wallets on a local chain, `ensureSmartWalletThenPublish` and a revoke with no registered wallet say to set `thirdweb.modularWalletMode` to `'EOA'`. They asked the user to connect a wallet.
- With `seedDelegateAddress: false`, an EOA on the chain's known Seed delegate moves back to `Simple7702Account` on its next send. It was refused with `EIP7702_DELEGATED_ELSEWHERE`, so switching the delegate off locked out every EOA that had published through it. An EOA on any other delegate is still refused.
- `getVerifiedEncryptionKey`, `registerEncryptionKey` and `openEncryptionIdentity` work in a script that ran only `initPublish`. They threw because no EAS client was configured.
- `partsSent`, `expectedParts`, the "N of M parts are on chain" text and `onPublished` count the parts of a parked publish that a new one replaced. Without a `nonceKey` they counted only the new run's.
- `stopPublish` called before the database is ready, in a process that never starts the publish manager, marks the row `interrupted` once the database is there. The stop was lost, so the next load resumed the publish.
- `anchorArchive` refuses a wallet that attests as someone other than the Version's attester before it uploads anything. On the multiPublish route it uploaded first and then threw `ArchiveAnchorInterruptedError`.
- Publishing an edit of an item whose model was renamed no longer requires the new name's model schema, so an automation key can publish it. The Version stays under the Seed's own schema.
- `findPublishByNonceKey` with `modelName` also finds a Seed attested under an earlier name of the model, as when an item is unpublished and published again after a rename.

### Commits

#### Breaking

- sdk: sync and publish follow a renamed model's earlier names (7171e6d1)
- remove deprecated and unused /thirdweb exports (ebff9efe)
- remove ensureEip7702ModularAccountReady and its config option (09f69a3a)

#### Features

- publishSessionFromThirdwebWallet for hosts with their own connect button (894cb83c)

#### Fixes

- honour stops sent while a Publish looks up its wallet, and keep early ones across client.stop (c43bcb7b)
- count replaced runs' parts, report stopped starts, keep stops sent before the database (b7374d3f)
- check the anchor's attester before uploading on the multiPublish route (d859a872)
- read encryption keys in a script that ran only initPublish (19310e5b)
- refuse Claims readers would ignore before sending them (f35e723a)
- an EOA on the known Seed delegate moves back when the delegate is off (5760d3aa)
- sdk: record the schema a Seed was attested under, keep a rename back (2c4d35d2)
- sync the in-app token before every in-app wallet connect (de97bb11)

#### Other

- changelog for the batch 20 publish fixes; the deposit preflight prices the whole publish (4225197c)
- changelog for the in-app wallet cleanup, and connect buttons of your own (551e146d)
- drop revoke branches that could not be reached (6ca7d3f9)

## 0.8.6 (2026-12-27)

#### Breaking

- **Breaking:** `initPublish` throws `PublishPaymentConfigError` when `payment.sponsorPaymaster` is set on any sender but the EIP-7702 one (`bundlerUrl`). Its deposit is read on EntryPoint v0.8, so on a ManagedAccount (v0.6) or the connected wallet the publish preflight, `getSponsorStatus` and `useSponsorStatus` read the wrong deposit.
- **Breaking:** `PublishConfig` no longer has `gatewayTransport`, `gatewayHyperKey`, `modularAccountModuleData` or `useArweaveBundler`. Publish read none of them, except that `useArweaveBundler: false` threw. Delete them from the config: uploads go to `uploadApiBaseUrl`, or to Turbo with `payment.storage: 'user'`.

#### Features

- A publish reports the bytes it uploaded, the sum of its data items as sent, in `snapshot.context.uploadedBytes` and in the `uploaded_bytes` column of its `publish_processes` row (`latestRecord.uploadedBytes` from `useItemPublishStatus`). A publish split across transactions has one total for all its parts. Uploads of the publish it resumed or replaced count, and so do those of the item's earlier saved runs under the same `nonceKey`; each data item counts once. It is `0` with nothing to upload, and `null` when a size isn't known: the app's `signDataItems` uploaded, or an earlier version saved the run. See [Bytes uploaded](../../docs/PUBLISHING.md#bytes-uploaded).
- `BlobStore.prepare` can return `sizes`, the bytes it will send for each id. `arweaveBlobStore` does. A store that leaves it out makes `uploadedBytes` `null`.
- `openEncryptionIdentity({ account, unlock })` opens the encryption identity an account registered, on a device that doesn't hold it. It takes the registration `getVerifiedEncryptionKey` picks, reads its keystore manifest from Arweave and unlocks it with a recovery phrase, a passkey or a wallet signature. With `includeRevoked: true` it also opens the account's revoked keys, for older Versions, and returns `{ current, revoked, unopened }`. When there is no manifest to unlock it throws `EncryptionIdentityError`, whose `code` is `NO_REGISTRATION`, `NO_KEYSTORE`, `KEYSTORE_UNAVAILABLE` or `KEYSTORE_MISMATCH`.
- `@seedprotocol/encryption` is now a dependency. Its code loads when `openEncryptionIdentity` is called.
- `registerEncryptionKey` refuses a keystore manifest over 64 KiB, the most `openEncryptionIdentity` reads.

#### Fixes

- `getVerifiedEncryptionKey` finds the key of an account given without `0x` or with spaces around it. It returned undefined, as for an account with no key.
- The background worker that follows uploads until they are anchored on Arweave L1 stops with `client.stop()` and starts again with the next `client.init`. It was a timer that ran for the life of the process, which nothing outside the package could stop. A request it has open is aborted before the database closes, and its job is left as it was. It now also waits for the client: calling `initPublish` before `client.init` started it in every tab, not only the leader.
- That worker asks `arweaveGraphqlUrl` on its port. A gateway on a non-default port was never asked, and the data item ids went to the default public gateways.
- `ensureSmartWalletThenPublish` without `useModularExecutor` signs data items with `PublishConfig.dataItemSigner` when the caller passes no signer, as every other publish entry point does. It used the registered session's signer or the wallet's admin EOA ahead of the config's.
- A disconnect wins over a wallet that is still registering. `setPublishWallet` followed by `clearPublishWallet` before `client.init` finished saved the old wallet's addresses as owned and claimed drafts for it, and `ConnectButton` could register a wallet that was disconnected or replaced during its account lookup.
- `createManagedAccountTxSender` with a `paymasterUrl` other than `bundlerUrl` throws `PublishGasError` when the paymaster fails, as the EIP-7702 sender does: `SPONSOR_DECLINED` for a refusal, `SPONSOR_UNREACHABLE` when it can't be reached. Both came out as "Check that bundlerUrl and paymasterUrl support EntryPoint v0.6", and the attestation attempt could stay open although nothing was sent. Now it is recorded as not sent, so a retry sends again.
- The `SPONSOR_UNREACHABLE` message leaves out an API key in the paymaster's URL.
- `anchorArchive` that attests straight to EAS refuses a wallet that doesn't send as the Version's attester before it uploads anything. With `useDirectEas` it paid for the uploads and sent an anchor readers ignore, then threw `ArchiveAnchorInterruptedError`, and each retry sent another. An undeployed smart account, or a wallet with no `kind`, is refused before the uploads as well.
- `estimatePublishCost` and `heuristicPublishGas` give about the gas a publish uses; they gave 26 to 44% of it. `PUBLISH_GAS_HEURISTICS` is fitted to 100 publishes on OP Sepolia: 225,000 per transaction, 380,000 per new seed with its version and 216,000 per other attestation. `evm.gas`, `evm.eth`, `evm.usd` and `totalUsd` are about 2.4 to 3.3 times higher for those publishes. The deposit check of `payment.sponsorPaymaster` uses the same number, so it asks `confirmSelfPay` in cases where it counted on a deposit that was too small.
- `client.stop()` waits for the `publish_processes` writes already asked for before it closes the database. `PublishManager.stopPublish(seedLocalId)` followed by `client.stop()` could lose the `interrupted` mark: the row stayed `in_progress`, and the next client on that database restored the publish and ran it again. A run's last saved state, its end included, could be lost the same way.
- `PublishManager.stopPublish(seedLocalId)` works before `PublishManager.ready()` has resolved. A stop sent while saved publishes were being restored was dropped, so the publish was restored and went on uploading and attesting. Now restore leaves it and its row is marked `interrupted`; with no database yet, the row is marked once there is one. In a process that never starts the manager the row is marked at once.
- `PublishManager.stopAll()` during restore stops the publishes already restored and keeps the rest from starting until the publish wallet's addresses change, as it does afterwards. It was dropped too.
- `giveUpPublish` and `retryAttestations` sent during restore are applied once it ends. They were dropped.
- `createPublish` followed by `stopPublish` of the same seed, or `stopAll`, before the run starts resolves `undefined`. The run used to start anyway, without its publish lock. `item.publish()` and `startPublish` report it as `already_publishing`.
- A restored publish that saves or finishes while other publishes are still being restored has that recorded. Those events were dropped until restore ended.
- The `PublishChainConfigError` for an RPC that cannot be reached gives the host, a short reason and the HTTP status.
- Publishing an item with nothing to upload takes the attestation route chosen for the wallet. From an EOA without `useDirectEas` the first attempt failed with "EOA publishing must use the direct EAS path", and a retry worked.
- A publish refused because its seed is already being checked no longer lets a third one start beside the first. A publish stopped while its ownership was being read could block later publishes of that seed until a reload.

### Commits

#### Breaking

- refuse sponsorPaymaster outside the EIP-7702 sender (1bd98cf3)
- drop the config fields publish never read (fd1b3ee5)

#### Features

- a finished publish reports the bytes it uploaded (49fe0256)
- open an encryption identity from its registered keystore manifest (5ecb8f20)

#### Fixes

- encryption key lookups accept an account without 0x (58de6451)
- the L1 follow-up keeps the gateway's port and stops with the client (b63b7aae)
- ensureSmartWalletThenPublish signs data items with the config's signer first (521ed553)
- a disconnect wins over a wallet that is still registering (7232e2a4)
- report a paymaster failure on a ManagedAccount send as PublishGasError (05f0ac62)
- refuse an archive anchor before upload when the wallet isn't the attester (2af09b67)
- gas estimates match what publishes use (e10bc952)
- sdk: one readiness test and one init deadline (61dc30bd)
- a checking run releases only the seed it holds (e5485d5a)
- a publish with nothing to upload takes the wallet's route (0dc5320c)
- an unreachable RPC is reported by host only (adcf3526)
- stops sent before restore ends are honoured (6016cf08)
- client.stop() finishes pending publish row writes (0fd36af5)

#### Other

- signDataItems signs and uploads (109bd9e7)
- one path registers schemas and sends one-off attestations (dd4c6b4e)
- direct EAS publishes use the shared request normalizer (b624f744)
- publishItem reads waiting states from PUBLISH_RUN_STATE_PHASES (8d4fe122)
- one function prepares both upload phases (b630ffe8)

## 0.8.5 (2026-12-11)

#### Breaking

- **Breaking:** `initPublish` throws `PublishPaymentConfigError` when `payment.confirmSelfPay` is set without `payment.whenSponsorDeclines: 'user'`. Only the self-pay fallback calls it, so the callback never ran. `payment.sponsorPaymaster` is still accepted on its own: `getSponsorStatus` and `useSponsorStatus` read it without the fallback.
- **Breaking:** `estimatePublishCost`'s `evm.gas`, `evm.eth`, `evm.usd` and `totalUsd` now cover every part of a split publish: they include one base transaction cost (`PUBLISH_GAS_HEURISTICS.BASE`) for each part after the first when `expectedPublishTransactions` is above 1. They counted the base once however many parts the publish went out in. The `expectedPublishTransactions` JSDoc said each part costs `evm.gas` of its own; it now says what the figure includes.
- **Breaking:** Node 20 is no longer supported; the build targets Node 22. Node 20 reached end of life in April 2026.
- **Breaking:** `getArweave()` returns an arweave-js 3 instance (from 1.15). In Node its crypto results (`crypto.sign`, `crypto.hash`, `getSignatureData()`, `deepHash`) are `Uint8Array`, not `Buffer`; `wallets.getBalance()`, `wallets.getLastTransactionID()`, `network.getInfo()` and `network.getPeers()` throw on an HTTP error instead of returning the error body; requests time out after `timeout` (20 s by default) without response headers; malformed base64 throws. See the arweave-js 2.0.1 and 3.0.0 release notes.

#### Features

- Claims of stand-in identities: `attestClaimAsk({ wallet, standInUid })` attests an Ask from the stand-in seed's attester and returns its uid and `askKey`, a one-off private key for the link the contributor opens. `attestClaim({ wallet, identityUid, askUid, askKey })` attests the contributor's Claim, signed with that key (`claimKeySignature`); `attestClaim({ wallet, identityUid, standInUid })` lets the stand-in's attester claim it for an identity of their own. `revokeClaimAsk` and `revokeClaim` end a claim from either side. Each refuses before sending when the wallet isn't the right attester, a seed or the Ask isn't live, the Ask isn't by the stand-in seed's attester, or `askKey` isn't the Ask's key. `ensureClaimSchemas` registers and names both schemas; until then the helpers throw `ClaimSchemaNotRegisteredError`. Also `encodeClaimAskData`, `encodeClaimData` and the schema constants from `@seedprotocol/eas`.
- `PublishCostEstimate.evm.fallback` is `'user'` when `payment.whenSponsorDeclines` is `'user'` on a sponsored EIP-7702 sender: the user's wallet pays the gas if the sponsor declines. It is absent otherwise, and `repricePublishCostEstimate` keeps it. `evm.userPays` still says who pays if the sponsor accepts.

#### Fixes

- `PublishConfig.rpcTimeoutMs` and `thirdwebSecretKey` reach the public client of the EIP-7702 (`createPermissionlessTxSender`) and ManagedAccount (`createManagedAccountTxSender`) senders. Their reads kept viem's 10 s default and sent no secret key header. Both now build the transport from `publishRpcTransportOptions()`, which `chainClient` also uses for the publish chain client.
- `PublishConfig.seedDelegateAddress: false` publishes without the Seed delegate on a chain that has one: `getPublishConfig().seedDelegateAddress` is `undefined`, so EOAs delegate to `Simple7702Account` and attest through EAS directly. An empty or blank string now throws from `initPublish`; it used to switch the delegate off without saying so.
- The "N of M parts are on chain" text in a failed split publish's message counts the parts of every run, as `partsSent` and `expectedParts` do. After a replaced or restarted publish it counted only the failing run's parts and said "1 of 2" when 3 of 4 were on chain.
- A Publish that replaces a parked run and passes no `licenseOffer` sends the parked run's offer. It used to drop it, so the replacement attested the item with no offer. An offer the new Publish passes still wins.
- `EIP7702_DELEGATED_ELSEWHERE` (`Eip7702ModularAccountPublishError`) counts as a repeating attestation error, so a host can offer giving up first; a retry fails the same way until the EOA's delegation changes.
- When the receipt of an earlier part can't be read, `onPublished` still lists a short `attestationUids`, and a `console.warn` now names the part's attempt row id and tx hash and says its uids are missing from `onPublished`.
- The sponsor deposit preflight (`confirmSelfPay` with reason `'deposit_low'`) prices the whole publish, every part of a split one, including the 25,000 gas of the EIP-7702 authorization on an EOA's first publish through the Seed delegate; it left the authorization out.
- `estimateArchiveAnchorCost` returns `ArchiveAnchorCostEstimate` with `arweave` required, since an anchor is always priced on Arweave. Callers no longer get TS18048 reading `estimate.arweave.usd`.

#### Other

- Attestation data is encoded with `encodeEasData` and `decodeEasData` from `@seedprotocol/eas` instead of eas-sdk's `SchemaEncoder`, and schema UIDs come from `seedSchemaUid` (ADR 0041). The encoded bytes and UIDs are the same; encode errors are worded differently.
- `@ethereum-attestation-service/eas-sdk` is no longer a dependency, so installs no longer pull in eas-contracts and hardhat. Node processes no longer need `--import @seedprotocol/sdk/node-eas-lodash`.
- permissionless 0.5 (from 0.4) for the EIP-7702 and managed-account senders. It brings its own `ox` 1.x as a dependency instead of an optional peer.
- rdapper 0.18 (from 0.13) for domain ownership lookups. `normalizeRegistrableDomain` treats a CentralNic sub-registry name as registrable: `foo.uk.com` gives `foo.uk.com`, where it gave `uk.com`. `lookupDomainRegistry` reads WHOIS dates more strictly and prefers the registry's dates over a referral's, so for some ccTLDs its `creationDate`, and the fingerprint `fingerprintFromRegistrySnapshot` builds from it, can differ from what 0.13 returned for the same domain.

### Commits

#### Features

- encode attestation data with @seedprotocol/eas (ea90ce46)
- claim Ask and Claim helpers (0a47e773)

#### Fixes

- rpcTimeoutMs and the Thirdweb secret key reach the 7702 and ManagedAccount senders (965ba314)
- cost estimate counts each part's base gas, the sponsor preflight the authorization, and carries evm.fallback (70823313)
- refuse payment.confirmSelfPay without whenSponsorDeclines user (703ec999)
- seedDelegateAddress false turns the Seed delegate off; an empty string throws (c23d1c06)
- warn when an earlier part's receipt can't be read (d9e8a534)
- EIP7702_DELEGATED_ELSEWHERE counts as a repeating attestation error (128de20a)
- a replacing publish takes the parked run's licenseOffer (1baae7a1)
- the parts-on-chain note counts every run's parts (75748413)
- revokeClaim's errors name a Claim, not a stand-in Claim (8a18c8be)
- refuse a Claim on an Ask not by the stand-in's attester (2dc863ff)

#### Other

- mark the estimate's gas change Breaking, reword the preflight note (a26e224e)

## 0.8.4 (2026-12-05)

#### Breaking

- **Breaking:** A publish whose gas estimate the node can't make (a timeout, a rate limit, an error it words its own way) fails before sending with `PublishGasError` code `GAS_ESTIMATE_UNAVAILABLE`, the node's error as `cause`, on the `multiPublish` route, split or not (ADR 0036, amended). The direct-to-EAS route doesn't estimate gas, so it never fails this way. The attempt is not sent and the run parks with its uploads, so Retry estimates again. A call that reverts still fails at the send's simulation, with its reason. It used to send with a gas limit from the local estimate, at least 5M, which could be below the real cost: a part of a split publish sent that way reverted and paid for its gas.
- **Breaking:** A tab takes over a closed tab's publish, or restores one at load, only when its registered publish wallet may publish as the address the publish runs as: the row's `context.address` is the wallet's `publisherAddress`, its sender's or signer's address, or one of its `ownedAddresses`, in any letter case. With another wallet, or none, the row stays `in_progress`, the lock goes to the next tab queued for it, and `publishLockHolder` answers `'none'` while no tab runs it. The tab checks again when its wallet comes to publish as that address, and takes the publish then. A takeover used to attest with whatever wallet the tab held, and a reload with another account restored the run. A row saved with no address resumes as before. Restore at load now waits for the wallet: a host that restores before it registers one, as a page does before its wallet reconnects, gets the run when `setPublishWallet` registers the matching wallet, and a host that only passed a wallet to `createPublish` or `retryAttestations` (Node, automation) must register it with `setPublishWallet`, or its in-progress rows wait for ever.
- **Breaking:** A running publish attests only as the address it runs as (#89). When the attestation is about to go out, on either route and on every retry, with the registered publish wallet and that wallet doesn't publish as the run's `context.address` (the host registered another account without `PublishManager.stopAll()`, or cleared the wallet), or there is no wallet, nothing is sent. With Web Locks the run stops at the attestation step, its row stays `in_progress`, its lock goes, and `item.publish` rejects as after `stopAll` ("was stopped before it finished"); the publish resumes, reconciling first, in whichever tab's wallet comes to publish as that address, this tab included. Without Web Locks the run waits in place for the wallet. It used to attest with whatever wallet was registered, or fail with "no PublishWallet available". A wallet passed to `createPublish` or `retryAttestations` is still used as given, except the registered wallet passed back in, which counts as registered. `retryAttestations(seedLocalId)` with no account now keeps the run's wallet; it used to replace it with the registered one.
- **Breaking:** `resumesOnNextLoad` is removed. It was added in 0.8.3 for a host that no longer needs it, and restore at load now also depends on the tab's publish wallet, which a row alone can't say.
- **Breaking:** New `PublishConfig.seedDelegateAddress` (ADR 0040), defaulting to the new `SEED_DELEGATE_ADDRESSES[chain.id]`. That table lists OP Sepolia (11155420), where the Seed delegate is deployed at `0x0524B7cf7619224E054A29F334b33D8F3CB37970`, so on OP Sepolia an `accountMode: 'eip7702'` EOA whose signer can sign authorizations moves to it on its next send, with no config change. With it, the EIP-7702 sender delegates EOAs to the Seed delegate instead of Simple7702Account, and moves an EOA on Simple7702Account there on its next send. An EOA on Simple7702Account whose signer has no `signAuthorization` stays there and attests directly. `createPermissionlessTxSender` takes it as `delegate` and reports it as the new `SeedTxSender.delegatesTo` when the signer can authorize. `getPublishConfig().seedDelegateAddress` is the resolved address.
- **Breaking:** The EIP-7702 sender refuses an EOA delegated to an account other than Simple7702Account or the Seed delegate, such as a wallet vendor's smart account, with `Eip7702ModularAccountPublishError` code `EIP7702_DELEGATED_ELSEWHERE`, naming the current delegate, and leaves the attempt not sent. It used to take any code at the address as its own account and send UserOps to it.
- **Breaking:** `BlobStore` has a required `usesUploadApi: boolean`, true when the store sends uploads through the upload API or Turbo (`arweaveBlobStore` is true). `initPublish` requires `uploadApiBaseUrl` only for a store that uses it, and its error names the store. `PublishCostEstimate.arweave` is optional, absent when the store doesn't use the upload API, and the new `storage: { store, priced }` says which store the estimate is for and whether it priced storage; `totalUsd` is gas only when `priced` is false. A custom `BlobStore` must set `usesUploadApi`. New `EstimatePublishCostOptions.arweaveStorage` prices storage on Arweave whatever `blobStore` says; `estimateArchiveAnchorCost` sets it, since anchors always upload to Arweave.
- **Breaking:** `PublishBlocker` gains `'parked_in_other_tab'` and `'running_in_other_tab'`. `PublishManager.publishBlocker` returned `'none'` for a publish another tab holds; it now reads that tab's last saved state from the seed's latest `publish_processes` row and returns `'parked_in_other_tab'` when the publish waits in `attestationFailureRecoverable` or `attestationFailureRecoverableDirectToEas`, and `'running_in_other_tab'` otherwise, including before its first save.
- **Breaking:** `ensureWalletThenPublish` and `ensureSmartWalletThenPublish` return the new outcome `parked_in_other_tab` when another tab of the app holds the seed's publish parked after a failed attestation; nothing starts, and `item.publish` rejects with a message to retry it in that tab. `already_publishing` no longer covers that case; another tab's publish in any other state still gives it.

#### Other

- A publish through a registered wallet that sends as a ManagedAccount (`createManagedAccountTxSender`, with `useModularExecutor`) whose account isn't deployed on the publish chain fails in `checking` with `ManagedAccountPublishError` `MANAGED_ACCOUNT_NOT_DEPLOYED`, naming the account, before schemas are registered or anything is uploaded. It used to fail after the uploads with `MANAGED_ACCOUNT_SET_EAS_FAILED`. The sender's first transaction deploys the account.
- A `multiPublish` whose transaction succeeds with no `Attested` event from the attester on the configured EAS closes its attempt as reverted, so a retry sends again. On the Seed delegate route the send fails with the new `MultiPublishAttestedNothingError` (a `PublishTransactionRevertedError`, code `MULTI_PUBLISH_ATTESTED_NOTHING`); a run restored after a reload finds such an attempt and sends again. The Seed delegate inherits Simple7702Account's payable fallback, which accepts a call it doesn't route and attests nothing; that publish used to finish with no seed uid and no error.
- `waitForPublishReceipt` fails with `PublishServiceUnreachableError` `RPC_UNREACHABLE`, `userOpSent` `undefined`, once a request to the RPC has gone unanswered for three times `PublishConfig.rpcTimeoutMs` (30 s by default) with no response to any request since. viem's receipt wait drops the errors of the requests it polls with, so a publish whose RPC stopped answering after the send waited for viem's 180 s timeout and failed with `WaitForTransactionReceiptTimeoutError`. A receipt that isn't found yet still waits. The attempt stays open, since the transaction may still land.
- New `PublishServiceUnreachableError`, thrown in place of the bare `TypeError` ("Failed to fetch", "Load failed") when a publish request gets no response: `code` `BUNDLER_UNREACHABLE`, `RPC_UNREACHABLE` or `UPLOAD_SERVICE_UNREACHABLE`, `url` with API keys and client ids replaced by `REDACTED`, `userOpSent`, and the original error as `cause`. The EIP-7702 and ManagedAccount senders tell the bundler from the RPC by the failed request's URL, and set `userOpSent` to `false` before `eth_sendUserOperation`, `true` while waiting for the receipt and `undefined` when `eth_sendUserOperation` itself got no answer. With `false` the attempt closes as not sent, so Retry sends again without reading the chain; otherwise it stays open as before. A send through a thirdweb account can't be split that way: `userOpSent` is `undefined`, and Seed asks the chain RPC and then the bundler once each to name the one that is down, rethrowing the original error when both answer. It probes after a `TypeError`, an abort or timeout, or the `Error` that Bun 1.3's `fetch` throws with code `ConnectionRefused` or `ECONNRESET`. The Arweave blob store's upload throws `UPLOAD_SERVICE_UNREACHABLE` for a refused, dropped or timed-out request; its 120 s timeout used to throw a plain `Error`. The run saves `url` and `userOpSent` as JSON in the new `publish_processes` column `error_service` (migration 0034 in `@seedprotocol/sdk`), returned as `errorService` on `useItemPublishStatus().latestRecord`. Also new: `isPublishServiceUnreachableError`, which matches the error's JSON form after a restore, and `PublishServiceUnreachableCode`. See "A service that doesn't respond" in docs/PUBLISHING.md.
- A server host can finish a split publish under its `nonceKey` from a later try, in a new process, when every try of the job uses the same Seed database: restore brings back a run the process left during attestation, and `createPublish` with the same key goes on from the next part after a run the host stopped. "Resuming a publish on a server" in docs/PUBLISHING.md gives the order: `initPublish` with `dataItemSigner` and `onPublished`, `client.init` on the job's `filesDir`, `setPublishWallet`, `PublishManager.ready()`, then `createPublish` for the item found by its `seedLocalId` unless restore brought its run back.
- New `partsSent` and `expectedParts` in a publish run's context on the `multiPublish` route (ADR 0036), returned by `useItemPublishStatus` too: the parts of the publish recorded on chain, counting those an earlier try recorded, and the parts it is expected to take, `partsSent` at `checking` plus `expectedPublishTransactions`. `partsSent` rises after each part; `expectedParts` rises to one more than `partsSent` when the parts outrun the estimate, and is `partsSent` once the item's part records. A restored run reads `partsSent` from the rows. The hook reads both from the `in_progress` row's saved state when no run is in this tab.
- A run restored after a reload or restart calls `PublishConfig.onPublished` when it succeeds. It called nothing: a callback passed to `createPublish` isn't saved with the run, and the config's wasn't used in its place.
- A publish restored while it was preparing its uploads (`creatingArweaveDataItems` and the other states that run a step) failed with a database error, `undefined cannot be passed as argument to the database`: the step restarted with the item as it was saved, without its `seedLocalId`. Restore now gives the step the same item as the run.
- New `PublishConfig.rpcTimeoutMs`: how long the publish chain client waits for each RPC request. Unset, it is viem's 10,000 ms.
- The local gas estimate that cuts a split publish into parts, refuses an oversized publish before uploads and counts `expectedPublishTransactions` now adds 140,000 gas per attestation. It was about 70% of the node's estimate and is now about 95%, still below it, so the first cut is close to the one the node's estimate makes. `expectedPublishTransactions` is higher for the same graph: 200 items of one attestation each count 8 transactions, not 6.
- A node that says a sender "doesn't have enough funds" (Hardhat) is estimated again with a balance override, as "insufficient funds" is.
- After `PublishManager.stopAll()`, the next change of the addresses the registered wallet may publish as queues this tab again for the publishes it stopped and the takeovers it stopped waiting for; each resumes only with the matching wallet, as above. A host that stops publishes when the account changes and then registers the new account keeps its tabs ready to take over. Registering a wallet with the same addresses again doesn't count as a change, so stopped publishes wait for a different wallet, or a reload.
- New `PublishConfig.thirdweb.authOptions`: the sign-in options both in-app wallets offer, in the order the connect modal shows them. Unset, it is `['farcaster', 'email', 'passkey', 'phone']`, the list that was fixed before. Changing it rebuilds the wallets, so a config applied after the first render reaches the modal. `getPublishConfig().thirdweb.authOptions` is the resolved list.
- New `payment.whenSponsorDeclines: 'user' | 'fail'` (default `'fail'`) and `payment.confirmSelfPay(request)` for the EIP-7702 sender. When the paymaster declines a UserOp (a JSON-RPC error from `paymasterUrl`, or the bundler's `AA31`), `'user'` resends it without a paymaster under the same nonce, paid by the EOA, after `confirmSelfPay` agrees; `'fail'` fails the send. A paymaster that can't be reached, or answers an internal error, a rate limit or method not found, never falls back. Failures throw the new `PublishGasError` with code `SPONSOR_DECLINED`, `SPONSOR_UNREACHABLE`, `SELF_PAY_REFUSED` or `SELF_PAY_INSUFFICIENT_FUNDS`, and leave the attempt not sent. `whenSponsorDeclines: 'user'` needs a `paymasterUrl` separate from `bundlerUrl`; `initPublish` throws `PublishPaymentConfigError` otherwise, and on a sender other than EIP-7702 or with `payment.gas: 'user'`. `resolvePublishPayment(...).gas.fallback` is `'user'` when the fallback applies. `createPermissionlessTxSender` takes the matching `onSponsorDeclined` option. Also new: `SelfPayRequest`, `isPublishGasError`, `PublishGasErrorCode`.
- New `payment.sponsorPaymaster`: with `whenSponsorDeclines: 'user'`, `checking` reads that paymaster's EntryPoint v0.8 deposit before any upload, and when it is under `SPONSOR_DEPOSIT_MARGIN` (2) times the publish's estimated gas cost, asks `confirmSelfPay` with reason `'deposit_low'` and `estimatedCostWei`. A refusal fails the publish with `PublishGasError` `SELF_PAY_REFUSED` before anything is uploaded. Without `confirmSelfPay`, or when a read fails, the check is skipped. New `getSponsorStatus()` and `useSponsorStatus()` read that deposit (`null` without `sponsorPaymaster`).
- An EOA delegated to the Seed delegate, or whose EIP-7702 sender delegates it there with this publish, attests with `multiPublish` sent to its own address instead of directly to EAS, so references within one publish are linked and the EOA is the attester. Before it delegates, the simulation and gas estimate run the delegate's runtime code at the EOA. `checking` fails the publish with `ManagedAccountPublishError` `PUBLISH_PREFLIGHT_FAILED` when the delegate's `getEas()` isn't the configured EAS, and `MULTI_PUBLISH_NOT_ROUTED` names the delegate when its code lacks `multiPublish`. `estimatePublishCost` adds 25,000 gas for the authorization on that first publish. Without a Seed delegate, routing is unchanged.
- `BlobStore` gains an optional `reusable(id, upload)`. A run replacing a parked one (ADR 0036) asks it, instead of `assertStored`, whether it can reuse an upload's earlier id; a store that has no such method behaves as before. Resolving false (or throwing) has the upload prepared again.
- A split publish under a host `nonceKey` counts the parts already sent from the `publish_attempts` rows that sent under `publishNonceKey(nonceKey, k)`, whichever run sent them, so a try in a process with no record of earlier parts (a reload, a replacing run, another run of the app on the same database) goes on from the next part instead of starting at part 1 and failing with `NONCE_KEY_SPENT`. A part under the key that was sent and not settled stops the try with `AttestationOutcomeUnknownError` until reconcile settles it. When a part's key is spent and no row of this database explains it, `NONCE_KEY_SPENT` says the publish is partly on chain, points to `findPublishByNonceKey`'s `parts`, and says a split publish under a host key finishes only from the database that started it.
- `onPublished`'s `attestationUids` (and `PublishedBatchResult`) lists every part of a split publish: the parts an earlier try of the run recorded and, with a host `nonceKey`, the item's parts any run recorded under it (a run that was stopped or replaced, in this process or an earlier one), read from their `publish_attempts` rows (they keep the uids each part attested, migration 0033 in `@seedprotocol/sdk`), and then the finishing try's. It held only the finishing try's parts after a retry, a replacement or a restart. A part recorded before the migration is read from its receipt by `tx_hash`.
- `PublishCostEstimate.expectedPublishTransactions`: how many transactions a publish through the publish contract is expected to go out in (ADR 0036), counted as `checking` does, so a host can price the extra transactions before the author pays for uploads. It is absent on the direct EAS route, before `initPublish`, when `options.work` is passed, and when one item is too large for a transaction. `estimatePublishCost` builds the publish payload for it: about 150 ms for a graph of 200 items and 1 s for 2,000.
- The error `item.publish` rejects with when a split publish fails after some parts landed (a failure, a recoverable attestation failure or an unknown outcome) says "N of M parts are on chain", from the run's recorded attempts and `expectedPublishTransactions`; it gave the one-transaction text.
- Changed: `findPublishByNonceKey` reads the nonce sequences first and checks `maxBlocks` only when a part has landed and its logs must be read, so a key nothing landed under answers `{ sequence: 0n }` from any `fromBlock`, as in 0.8.2. 0.8.3 threw the `RangeError` first. `maxBlocks` also takes a finite number (rounded down to a `bigint`); it threw a `TypeError` for one. NaN and negative numbers still throw a `TypeError`.
- `isRepeatingAttestationError` is true again for a restored `PublishNonceKeyError` or `PublishChainConfigError` in the published build, which gave `false` because it compared `name` with the minified class name (0.8.3). It now compares with the literal names, so it also holds under a consumer's own minifier. Every package's build now keeps class and function names (`keepNames`), so errors and logs show the real names; `EnsViemMissingError.constructor.name` in `@seedprotocol/query` was `_`.
- `createPublish` takes `licenseOffer: { termsHash, spdx, legalTxId? }` (ADR 0039): the offer is attested on the root item's Version in the transaction holding the root's property attestations, on both routes. `PublishedBatchResult.licenseOfferUid` is its uid. When the newest offer the same attester made on the Seed from this device has the same terms and isn't revoked, and EAS lists no later offer from that attester on the Seed with other terms or revoked, the publish sends no offer and reports that one's uid. An offer from another client made seconds earlier can be missing from the EAS indexer; when the offers can't be listed, the publish sends the offer. The publish fails before any upload with `InvalidLicenseOfferError`, or `LicenseOfferSchemaNotRegisteredError` until the schema is registered with the new `ensureLicenseOfferSchema(wallet)`. Also new: `LICENSE_OFFER_SCHEMA_DEF`, `LICENSE_OFFER_SCHEMA_NAME`, `LICENSE_OFFER_SCHEMA_UID`, `encodeLicenseOfferData`.
- A publish whose tab closes partway is taken over by an open tab of the app, which resumes it as a reload would (ADR 0038). Each tab queues for the publish lock of every in-progress publish another tab runs, found at restore or announced by the tab that started it, and the first in the queue gets it when that tab closes. A publish that reaches attestation there uses that tab's wallet, so a wallet that asks to confirm each transaction asks in that tab. With `multiTab: 'off'` a tab takes over only publishes it found at load.
- New `onPublishLockHolderChange(listener)`: calls back with a seed whose publish lock holder may have changed, so the listener can read `publishLockHolder` again. It fires when this tab takes or lets go of a lock, when a lock it queued for is granted, and when another tab announces it took one. `useItemPublishStatus` re-reads `heldBy` on it; `heldBy` was read again only when the row or this tab's run changed.
- `PublishManager.stopPublish` lets the seed's publish lock go once the row is marked `interrupted`, not before, so a tab waiting to take the publish over doesn't resume it. A Publish of that seed sent meanwhile waits for the lock to go.
- New Inclusion and Staff half helpers (see docs/PUBLISHING.md): `ensureInclusionSchema`, `ensureStaffSchema`, `attestInclusionHalf`, `attestStaffHalf`, `revokeInclusionHalf`, `revokeStaffHalf`, `encodeInclusionData`, `encodeStaffData`, and `PairSchemaNotRegisteredError` (code `PAIR_SCHEMA_NOT_REGISTERED`). A half's `recipient` is the other side's seed attester and its `refUID` the half it answers. The attest helpers read the seeds, the pinned Version and the referenced half from the chain and refuse before sending when the wallet isn't the half's attester, both seeds share an attester, the Version isn't a live Version of the post by its attester, or the referenced half doesn't match.
- `useItemPublishStatus` returns `heldBy`, which tab holds the seed's publish lock (`'here'`, `'other-tab'`, `'none'`; `undefined` until read). When another tab holds an `in_progress` publish, `publishValue` is the state that tab last saved; it was `undefined`, so a publish parked in another tab looked like one with no state. `heldBy` is read again when the row or this tab's run changes, and when the seed's publish lock holder may have changed (`onPublishLockHolderChange`).

### Commits

#### Breaking

- remove resumesOnNextLoad (ae73aade)

#### Features

- OP Sepolia defaults to the deployed Seed delegate (3691be96)
- PublishServiceUnreachableError for a publish request with no response (2b3d95fc)
- partsSent and expectedParts on a publish run (3f451d29)
- a running publish attests only as the address it runs as (97332cd7)
- rpcTimeoutMs for the publish chain client (caa3438c)
- EOAs delegated to the Seed delegate publish with multiPublish (8e43a3b0)
- EIP-7702 sender delegates to the Seed delegate when one is configured (7cc3f380)
- let the app choose the in-app sign-in options (09de0721)
- sponsor deposit preflight and useSponsorStatus (34c2e25b)
- fall back to user-paid gas when the sponsor declines (5b99d64b)
- payment.whenSponsorDeclines and confirmSelfPay config (f05310c1)
- onPublished lists the uids of every part of a split publish (fd8110fe)
- estimatePublishCost returns expectedPublishTransactions (52149d61)
- useItemPublishStatus re-reads heldBy when the lock changes (4fd448b3)
- sdk: tabs hear when another tab takes a publish lock (62c2efef)
- an open tab takes over a publish whose tab closed (a2d7b38b)
- waitForPublishLock and onPublishLockHolderChange (f90a1eb5)
- useItemPublishStatus shows a publish parked in another tab (8695d411)
- startPublish returns parked_in_other_tab for a publish parked in another tab (5badf45e)
- publishBlocker reports a publish parked or running in another tab (faf7ca34)
- Inclusion and Staff schemas and half helpers (0e60532d)
- send a license offer with a publish (1cf18483)

#### Fixes

- count Bun 1.3's fetch connection error as no response (5862229d)
- send a licence offer when another client's later offer changed the terms (abe02909)
- skip the ManagedAccount deploy check for a wallet with no sender (abef0b4e)
- refuse an undeployed ManagedAccount sender before uploads (3f53762f)
- forget a restored run's id once the manager holds it (ee667b53)
- a multiPublish that attested nothing closes its attempt as reverted (b81e8e79)
- waitForPublishReceipt fails with RPC_UNREACHABLE when the RPC stops answering (3841a007)
- a restored run never handed to the manager stops waiting (14c2190b)
- a reverting gas estimate isn't reported as unavailable (5ead5425)
- count each attestation's base cost in the local gas estimate (5f632d5c)
- don't send a publish whose gas estimate can't be read (14d5027d)
- a tab's owned addresses count for the takeover wallet check (6e61edbf)
- a tab takes over or restores a publish only with its wallet (5acf5d62)
- Seed delegate review fixes (caa5d4f3)
- sponsor fallback review fixes (dd59b78f)
- don't send UserOps from an EOA delegated to another account (863e95f9)
- route a pending part under the host key to outcome-unknown, harden uid reads (e4a5dc94)
- a host nonceKey that finished a publish of the item isn't continued (a6c89d3e)
- count a split publish's parts from the rows under the host nonce key (33bfb35c)
- ipfs, sdk: a store without usesUploadApi still needs the upload API (3591beec)
- say how many parts of a split publish are on chain in a failure (55f1a2ea)
- findPublishByNonceKey answers an unused key from any fromBlock (ed573232)
- recognise restored repeating errors in the built package (98cc540c)
- encryption: null for non-envelope bytes; encryption doc fixes (ebd00677)
- ipfs: check the IPFS copy when a replacing publish reuses an upload (6830a696)
- an IPFS-only store needs no upload API and prices no Arweave storage (bdc61c99)
- don't repeat the Seed's newest license offer from another run (d55442b0)
- read an attested license offer from the run's recorded attempts (8264e4bc)
- don't attest a license offer twice after a direct EAS crash (016b6a4a)
- takeover races with stop, Publish and stopAll (183a2ccf)

#### Other

- an open tab takes over a closed tab's publish (ADR 0038) (ec06943f)

## 0.8.3 (2026-11-23)

#### Breaking

- **Breaking:** Publishing a seed whose run in this tab waits in `attestationFailureRecoverable` or `attestationFailureRecoverableDirectToEas`, with no open attestation attempt, replaces that run instead of returning `already_publishing`: the old run is stopped and recorded `interrupted`, and the new one reuses its uploads where `itemPropertyLocalId` and content hash match and the blob store still holds them, and takes its `nonceKey` unless the host passes one, going on from the parts sent under that key; a different key, or none, starts at part 1. A run that a retry moved on before the replacement keeps running, and the Publish returns `already_publishing`. A Publish sent while restore runs waits for it, so a restored parked run is replaced too. Hosts that called `stopPublish` to get past a parked publish can drop that call.
- **Breaking:** `ensureWalletThenPublish` and `ensureSmartWalletThenPublish` (from `@seedprotocol/publish/thirdweb`) return the new outcome `attempt_open` when an attestation attempt for the seed is open, in any state; nothing starts. `PublishManager.createPublish` resolves `undefined` then, and `item.publish` rejects with a message naming `retryAttestations` and `settleAttestationAttempt`. New `PublishManager.publishBlocker(seedLocalId)` resolves `'none'`, `'running'`, `'parked'` or `'attempt_open'` (type `PublishBlocker`).
- **Breaking:** `findPublishByNonceKey` takes `maxBlocks`, how far behind the chain head `fromBlock` may be: 1,000,000 blocks (100 `eth_getLogs` calls) by default. A `bigint` changes the cap and `Infinity` removes it. Further back it throws a `RangeError` naming the option before reading any logs; it walked to the head with no bound, about 5,100 calls from block 0 on OP Sepolia. A finite `number` throws a `TypeError`.
- **Breaking:** A publish with `CreatePublishOptions.nonceKey` whose wallet sends without the key fails with `PublishNonceKeyError` code `NONCE_KEY_UNUSED` once the send returns, with the new `transactionHash`. That happens with `fromThirdwebAccount(account, { pinsNonce: true })` on a smart wallet built without `overrides.getAccountNonce: seedAccountNonce`. The attempt keeps the hash, so a retry settles the transaction from the chain and doesn't send again. The publish went on: it logged a warning and recorded the attempt with no key, so a retry from another process passed the `NONCE_KEY_SPENT` check and could attest a second time. Without a host `nonceKey` such a send is still recorded with no key, as before.

#### Other

- Depends on `drizzle-orm` `^0.45.4` (was `^0.44.3`). Versions before 0.45.2 wrote names passed to `sql.identifier()` and `sql.as()` into SQL unescaped (CWE-89). An app that also imports `drizzle-orm` should move to 0.45 so both use one copy.
- `isRepeatingAttestationError` matches `PublishNonceKeyError` and `PublishChainConfigError` by `name` too, so it is true for those errors on a publish restored from the database, whose error is a plain object. It is false for `NONCE_KEY_UNUSED`, since a retry settles that send.
- `giveUpPublish` on a publish that an open attestation attempt keeps waiting logs a warning naming the attempt and what settles it: `resolveAttestationAttempt` from `attestationOutcomeUnknown`, `retryAttestations` from the other waiting states. It did nothing visible, and from `attestationOutcomeUnknown` the run can't reach `failed` until that attempt is settled.
- A publish through the publish contract too large for one transaction goes out as several `multiPublish` transactions in the same run, with no option to turn it off (ADR 0036). Each part is the longest run of leading units (one request, or one cycle of references) that fits the local gas estimate and the calldata limit, shortened by bisection to fit the RPC gas estimate under the lower of `maxPublishGas` and the block gas limit. An RPC estimate that fails with "gas required exceeds allowance", even after a retry with a balance override, counts as too large: the part is shortened, and a single unit that still fails is refused with `PUBLISH_TOO_LARGE` before it is sent. It used to be sent with the fallback gas limit and run out of gas. After each part is recorded the payload is rebuilt from the rows, so later parts reference earlier parts' Seeds by uid; the run ends once the part holding the item is recorded. Each part is its own `publish_attempts` row and clears its Seeds' co-publish rows as it records. `easPayload` and `publishedBatch` hold the parts the finishing try recorded; a publish that went on from an earlier try's parts (a retry, a restore, a replacing run) leaves those out. `onPublished` fires once. A reconcile that finds a part landed records it and sends the rest. A part whose pinned attempt reconcile finds not landed goes again with the requests that attempt stored, not a part cut again from the rebuilt payload. An edit to a related item an earlier part published waits for that item's own publish.
- `PUBLISH_TOO_LARGE` means one item, or one cycle of references, is too large for a transaction on its own, and its message names it. It no longer says to publish related drafts on their own first. `checking` refuses such a publish before any upload is paid for, building the payload with a 43-character placeholder for each upload's Arweave id so storage transaction attestations are sized as they will be sent.
- New `expectedPublishTransactions` in the publish context, set when `checking` passes on the `multiPublish` route: how many transactions the local estimate expects. The RPC estimates at the send can raise it.
- `PublishUpload` records `contentHash`.
- A host `nonceKey` covers every part of a split publish: part 1 sends under the key it always did, and part *k* under `publishNonceKey(nonceKey, k)`, which takes a new `part` argument. `findPublishByNonceKey` returns the new `parts`, every landed part read until a key with sequence 0; `sequence` and `userOp` stay part 1's. A host that reads EntryPoint by its own key sees only part 1. The number of parts already sent is read from the run's recorded attempts, so a tab that reloads between parts sends the next part under the next key rather than failing with `NONCE_KEY_SPENT`.
- New `resumesOnNextLoad(record)` says whether the next load resumes an in-progress publish row, by the rule the publish manager restores with: a publish saved mid bundler upload doesn't resume unless it had nothing to upload, and is marked `interrupted`. False for a finished or unreadable snapshot.
- `estimateArchiveAnchorCost` with `rates` needs no `initPublish` under the default `tagPolicy: 'discoverable'`, as in 0.8.1; without a config the estimate has no `arweaveUploadTags`. It threw "Call initPublish() …".
- `estimatePublishCost` leaves out references back to items the publish creates for a registered wallet whose publisher is an EOA without `useDirectEas`, which attests directly to EAS and defers them. It counted one attestation too many per back reference there. The default follows the route the publish takes, reading the publisher's account code once per estimate.

### Commits

#### Features

- Publish replaces a parked run and reuses its uploads (f6838f6d)
- refuse before uploads only when one unit is too large (2d3494c2)
- derive a nonce key per part from a host nonceKey (90d78f15)
- send a publish too large for one transaction as several parts (bfbc670f)
- fit a publish part to the gas ceiling by RPC estimate (a62ed659)
- cut a publish payload into dependency units and parts (689431ac)

#### Fixes

- giveUpPublish says why an open attempt keeps the run waiting (e652bc69)
- treat "gas required exceeds allowance" as a part too large (c813c464)
- fail a publish whose wallet ignored the host nonce key; restored error matching (81bfb2af)
- resume a split publish from the attempt's stored requests (1145415c)
- mapping, arweave, sdk: batch 17 Phase 5 (5df16a02)
- count a split publish's parts from its recorded attempts (cd62989d)
- maxBlocks on findPublishByNonceKey, anchor estimate without initPublish, EOA back references (813b0c0a)
- refuse a publish too large for one transaction before uploading; export resumesOnNextLoad (8308dcfc)

#### Other

- split publishes across transactions (ADR 0036 accepted) (4b1b1b13)

## 0.8.2 (2026-11-09)

- **Breaking (types):** `AttestationOutcomeUnknownError` has `reason`: `pinnedNotLanded`, `noEvidence` or `chainUnreadable` (type `AttestationUnknownReason`). Its constructor is `(seedLocalId, attempt, reason, cause?)`; it was `(seedLocalId, attempt, cause?)`, so code that builds the error, such as a test mock, passes a reason.
- **Breaking (types):** `enrollPublishAutomation` revokes the earlier live PublishAuthorizations for the same session key and app once the new one lands, one transaction each. A failed lookup or revoke logs a warning and leaves that grant live until it expires. The result has the new, required `revokedAuthorizationUids`, so code that builds an `EnrollPublishAutomationResult` adds it. A 90-day renewal used to leave one live grant per enroll.
- New `PublishManager.giveUpPublish(seedLocalId)` ends a publish waiting in `attestationFailureRecoverable`, `attestationFailureRecoverableDirectToEas` or `attestationOutcomeUnknown` as `failed`, keeping its error, so the row has its `errorCode`. Those states take a new `giveUp` event, which goes through the new `checkingGiveUp` state and back to the waiting state while an attestation attempt for the seed is open. `stopPublish` was the only way out, and it records `interrupted` and clears the error (ADR 0030).
- New `PublishManager.settleAttestationAttempt(seedLocalId, publisherAddress)` settles a seed's open attestation attempts from the chain when no publish is waiting on them: it records landed transactions, closes reverted ones and never sends. It resolves an `AttestationSettleResult`: `settled`, `unknown` with the attempt and a reason, or `running` while a publish of the seed runs in this tab or another tab holds its lock (ADR 0030).
- New `isRepeatingAttestationError(error)` is true for attestation errors that come back on every retry until something outside the publish changes: `PublishNonceKeyError`, `PublishChainConfigError`, and the `ManagedAccountPublishError` codes `PUBLISH_PREFLIGHT_FAILED`, `PUBLISH_TOO_LARGE`, `MULTI_PUBLISH_NOT_ROUTED`, `USEROP_REVERTED`, `USEROP_FAILED_NO_REASON`, `MANAGED_ACCOUNT_NOT_DEPLOYED` and `EXECUTOR_MODULE_NOT_INSTALLED`. The publish still waits for `retry` or `giveUpPublish`.
- `resolveAttestationAttempt` retries the publish only when it runs in this tab. With none it updates the attempt and logged `Publish process with seedLocalId "…" does not exist.`; it now updates the attempt only.
- `ensureEasSchemasForItem` and `ensureEasSchemasForModels` register a property's schema with the zero resolver when only someone else's registration of the definition exists (one with a resolver). They reused that registration, so publish attested under a schema whose resolver runs on each attestation (ADR 0035).
- `EasSchemasNotRegisteredError`, `ArchiveAnchorSchemaNotRegisteredError` and `EncryptionKeySchemaNotRegisteredError` say to register with any wallet that isn't a session key; they said "the owner wallet". No wallet has to be the registrar (ADR 0035).
- New `encryptPrivateUpload` config option encrypts the uploads of private properties (ADR 0033). Build it with `createPrivateUploadEncryptor` from `@seedprotocol/encryption`, which isn't on npm yet. Without it, publishing a private value fails with `PrivateUploadNotEncryptedError` before anything is uploaded.
- New `registerEncryptionKey(input, { account })` registers an account's encryption key (ADR 0033): it uploads the keystore manifest to Arweave with only `Content-Type: application/octet-stream`, `Content-SHA-256` and `Seed-Encryption: seed-private/v1` (no configured `arweaveUploadTags`), then the account attests `seedprotocol.encryptionKey` with the key id, the three public keys, the binding signature from `signKeyBinding` and the manifest's transaction. The wallet must send as `account` itself, so an EOA attests directly and a ManagedAccount or 7702 account through its UserOp sender; a session key's wallet is refused. It checks the key id against the public keys and the manifest, and the binding signature against `account` and the publish chain, before uploading, and throws the new `EncryptionKeySchemaNotRegisteredError` (code `ENCRYPTION_KEY_SCHEMA_NOT_REGISTERED`) when the schema is missing. Once the new registration lands it revokes the account's earlier live ones in one more transaction, skipping any the indexer still lists that EAS already shows revoked; the result's `revokedRegistrationUids` lists them, and a failed lookup or revoke logs a warning and leaves them live. `ensureEncryptionKeySchema(wallet)` registers and names the schema once per chain. Also exported: `encodeEncryptionKeyData` and `ENCRYPTION_KEY_SCHEMA_DEF`, `_UID` and `_NAME`.
- New `getVerifiedEncryptionKey({ account })` returns the registration to wrap an account's private Versions to: the newest one the indexer lists that EAS on the publish chain confirms with `getAttestation` is live, from `account`, under the encryption key schema and with the data the indexer decoded, whose key id matches its public keys, and whose binding signature names `account` and the publish chain, so another account's keys copied into a registration aren't used. Adds `@noble/curves` as a dependency for the Ed25519 check. It skips listed registrations that fail, returns `undefined` when none passes, and throws when the chain can't be read.
- New `publishLockHolder(seedLocalId)` resolves `'here'`, `'other-tab'` or `'none'`: whether this tab runs the seed's publish, another tab does, or no tab holds its lock. Every tab sees the same `in_progress` rows, so an app can now tell the tab running a publish from the others. `'none'` on an `in_progress` row means the tab running it closed, and the publish waits for the next tab to load. Without Web Locks (Bun, old browsers) it resolves `'here'`; Node has them for its process. Its type is `PublishLockHolder`.
- `estimateArchiveAnchorCost` prices the files and the path manifest as the two bundles `anchorArchive` sends, each charged Arweave's 256 KiB minimum, sizes the tags `tagPolicy` adds, and returns `alreadyAnchored: true` with every cost 0 for a bag the attester already anchored. It priced one bundle, ignored `tagPolicy`, and priced a bag `anchorArchive` would send nothing for. It returns the new `ArchiveAnchorCostEstimate`. `estimatePublishCost` takes `uploadTags` and `uploadBatches` for this.
- `anchorArchive` signs uploads with the publish wallet's data item signer when neither the options nor the config give one, as a publish does. With ConnectButton and no `dataItemSigner` in the config, its uploads failed.
- `anchorArchive`'s JSDoc says that a retry before the indexer shows a sent anchor can send a second one, and why that's accepted (ADR 0029).
- The `ethers` dependency is `^6.14.0`. `fromEthersWallet` signs EIP-7702 authorizations with `Wallet.authorize`, which ethers added in 6.14. A `Wallet` from an app's own ethers 6.13 failed its first UserOp with `wallet.authorize is not a function`; it now rejects with the new `EthersAuthorizeUnsupportedError` (code `ETHERS_AUTHORIZE_UNSUPPORTED`).
- `enrollPublishAutomation` from `@seedprotocol/publish/thirdweb` connects the in-app admin wallet only when the Seed executor has to be installed. The core `admin` option takes a function for that.
- `confirmUploadAboveBytes: Infinity` never asks for a confirm. A publish over a quarter of the device's memory asked anyway; `memory.risk` on the estimate still reports it.
- `item.publish()` rejects with `PublishWalletMissingError` when no publish wallet is connected. It rejected with a plain `Error` carrying the same message.
- With `useModularExecutor`, `resolvePublishPayment` and the cost estimate report the gas payer of a registered wallet that sends as the ManagedAccount: `createManagedAccountTxSender` gives `sponsor: 'paymaster'`, or `payer: 'user'` with `sponsored: false`. They reported `sponsor: 'thirdweb'` for every wallet in that mode. `resolvePublishPayment` takes the wallet as a second argument, and `SeedTxSender` has the new optional `gas`.
- A failed block read while sizing a publish's gas keeps the estimate, capped at `maxPublishGas`. It failed the publish.
- The bundler fee estimate stops asking `pimlico_getUserOperationGasPrice` only after a JSON-RPC method-not-found error. An HTTP error or other answer turned it off for the sender's life, and a network error failed the send; both now fall back to the chain's estimate for that one call.
- `multiPublish` encoding refuses a reference whose slot holds anything but the draft's local id, its placeholder or zero, naming the value. The contract checks only the placeholder, so a wrong value there was overwritten without a trace.
- `findPublishByNonceKey` and reconcile read EntryPoint logs 10,000 blocks at a time up to the head. They asked for every block since `fromBlock` in one `eth_getLogs`, which public RPCs such as sepolia.optimism.io refuse past 10,000 blocks, so a lookup after about 5.5 hours threw and reconcile stopped at `attestationOutcomeUnknown` though the UserOp had landed.
- `fromThirdwebAccount(account, { pinsNonce: true })` on a smart wallet built without `overrides.getAccountNonce: seedAccountNonce` warns after a send, and publish records the attempt with no nonce key. Reconcile read sequence 0 under a key the send never used and sent again, which could attest twice after a lost receipt. New `SeedTxRequest.onNonceKeyIgnored`, for a sender with `pinsNonceOn` that knows a send didn't use its key.
- With `useModularExecutor`, `CreatePublishOptions.nonceKey` checks the ManagedAccount the publish sends from. It checked the registered wallet, so ConnectButton's in-app wallet was refused with `NONCE_KEY_NOT_PINNED`.
- `resolveAttestationAttempt` throws a `TypeError` for a `txHash` that isn't `0x` and 64 hex digits, and records nothing. It recorded any string, and reconcile then waited on a receipt for it.
- `UnrecordedAttestation`, the type of `AttestationRecordError.unrecorded`, is exported.
- `estimatePublishCost` counts a reference back to an item the publish creates, as a publish through the contract attests it, unless `useDirectEas` is set. New option `backReferences` (`'link'` or `'defer'`) overrides that. It counted one attestation too few per back reference.
- Cost estimates take the storage price from Turbo's `/v1/price/bytes`, the payment service in `payment.userStorage` or ArDrive's. If Turbo doesn't answer, they use Arweave's `/price` on the configured gateway, then on arweave.net. They used to ask only the configured gateway, so `estimatePublishCost` and `estimateArchiveAnchorCost` threw behind an upload proxy with no `/price` route.
- New `PublishConfig.blobStore` and the `BlobStore` interface (ADR 0026): where Image, File, Html and Json bytes go. Publish calls its `prepare` for the ids, `send` for the uploads, and `assertStored` before attesting. The default, exported as `arweaveBlobStore`, does what publish did before. `anchorArchive` always uploads to Arweave. Readers on other devices need the store's `BlobSource` in `SeedConfig.blobSources` to load the files.

### Commits

#### Breaking

- settle open attempts outside the reconcile actor, with a reason when unknown (4e592dc7)
- batch 16 publish fixes outside nonce pinning (6fb4b179)

#### Features

- classify attestation errors that repeat on retry (690b138f)
- giveUp ends a waiting publish as failed once no attempt is open (8243103d)
- settle a seed's open attempt with no run waiting on it (2c33193e)
- encryption, eas: bind encryption keys to the account; make the EOA stanza opt-in (74e59a83)
- eas: verify encryption keys on chain and revoke on rotation (2d4db080)
- encrypt the uploads of private properties (739895e2)
- register an encryption key from the user's account (f6d227d1)
- publishLockHolder says which tab runs a seed's publish (d2b5af1a)
- BlobStore seam with Arweave as the default store (321c6760)

#### Fixes

- settle waits for restore; keep sendAttested off verifyPublishChain (b0be9d46)
- eas, query, sdk: identify schemas by definition-derived UID, not by name (63610e20)
- archive, arweave, rdf, vite: archive /seed entry, bag format 2, raw reads, rdf defaults (ce7c0ca8)
- archive anchor estimate, signer fallback and retry note (ef16a1d8)
- chunk pinned-nonce log reads; record unpinned sends; check the in-app sender (42cca8e7)
- sdk: count linked back references in summarizePublishWork and the cost estimate (cc0a3601)
- storage price from Turbo, with Arweave /price as the fallback (7c2d1606)

#### Other

- adr: any wallet registers schemas; readers identify them by UID (f019f1f7)

## 0.8.1 (2026-11-04)

- **Breaking:** a publish fails with `PUBLISH_TOO_LARGE` before anything is sent, with no RPC call, when its calldata is over 120,000 bytes or its data alone needs more than the new `maxPublishGas` config (default 16,000,000 gas). The message names the three largest requests. The direct-to-EAS route checks each request's property transaction against `maxPublishGas` from its attested data alone, with no calldata check and no seed creation cost, since its seed and version go in their own transactions. A gas estimate over `maxPublishGas` fails the same way; the limit used to be the block's.
- **Breaking:** `signDataItems` and `getPublishUploadData` give each upload as `blob: Blob` instead of `data: Uint8Array`. Use the SDK's new `readPublishUploadBytes(upload)` where you need the bytes. For a file the Blob is disk-backed, so a publish no longer loads every upload before signing the first one. A file edited during the publish now fails it with the SDK's `PublishUploadChangedError` (code `UPLOAD_CHANGED_DURING_PUBLISH`, message "the file changed during the publish"); before, the publish signed the bytes it had already read.
- New `CreatePublishOptions.nonceKey`: the host's own id for a publish, such as a job id. Its `multiPublish` UserOp is sent under an EntryPoint nonce key derived from it (`publishNonceKey`), so tries from different processes or with new items land once. A key can't be used without a sender that pins its nonce, on a direct EAS publish, or after a UserOp landed under it: each fails with the new `PublishNonceKeyError` (`NONCE_KEY_NOT_PINNED`, `NONCE_KEY_DIRECT_EAS`, `NONCE_KEY_SPENT`) in `checking`, before any upload. New `findPublishByNonceKey({ sender, nonceKey, fromBlock, entryPoint? })` reads what landed under a key from EntryPoint, v0.6 unless `entryPoint` is given, with no local rows. Its result type is `PublishByNonceKey`, and the error codes' type is `PublishNonceKeyErrorCode`. With `modelName`, a successful UserOp also carries `seedUids`, the new Seeds of that model its sender attested in it, and `seedUid` when there is one.
- `@seedprotocol/publish/thirdweb` exports `seedAccountNonce`, the `getAccountNonce` override `getManagedAccountWallet` uses. A thirdweb smart wallet built with it can be wrapped with `fromThirdwebAccount(account, { pinsNonce: true })` and pins its nonce.
- `AttestationAttemptOpenError`, `AttestationOutcomeUnknownError` and `AttestationRecordError` have a `code`: `ATTESTATION_ATTEMPT_OPEN`, `ATTESTATION_OUTCOME_UNKNOWN` and `ATTESTATION_RECORD_FAILED`. A saved publish row keeps it in `errorCode`, so a host can tell them apart after a reload without reading the message.
- `anchorArchive` takes `resumeFrom`. A failure after an upload throws `ArchiveAnchorInterruptedError` (code `ARCHIVE_ANCHOR_INTERRUPTED`), whose `resume` (`ArchiveAnchorResume`) lists what was uploaded, so a retry doesn't pay for it again.
- `anchorArchive` and `estimateArchiveAnchorCost` take `expectedAttestations`.
- New `anchorArchive(item, options)`: uploads a reproducible bag's files that no transaction holds, then its path manifest, and attests both on the Version (ADR 0029), by the route a publish takes, with no new session-key permission. Repeating it for the same bag returns the existing anchor. `tagPolicy` is `discoverable` or `hash-only`. New `estimateArchiveAnchorCost(item)`, `ensureArchiveAnchorSchema(wallet)`, `encodeArchiveAnchorData`, `ArchiveAnchorSchemaNotRegisteredError` (code `ARCHIVE_ANCHOR_SCHEMA_NOT_REGISTERED`), `ARCHIVE_ANCHOR_SCHEMA_DEF`, `ARCHIVE_ANCHOR_SCHEMA_NAME`, `ARCHIVE_ANCHOR_SCHEMA_UID`, and the types `AnchorArchiveOptions`, `AnchorArchiveResult`, `ArchivePackageOptions` and `ArchiveTagPolicy`.
- `@seedprotocol/archive` is a dependency.
- When a publish's gas estimate can't be made, it is sent with its size-based estimate plus 30% if that is above the 5,000,000 fallback, capped at `maxPublishGas`.
- The message for a UserOp that failed with no revert reason names the size limits.
- A `multiPublish` that landed and failed to record locally is no longer sent again. Its seed, version and property uids are written in one database transaction, so a failure leaves none of them, and the publish keeps the transaction hash. The new `AttestationRecordError` reports the failure, and `retryAttestations` records from the receipt without sending. A failure partway used to leave property uids recorded without their seed uid, and Retry then attested a second Seed.
- A `multiPublish` commits a row to the new `publish_attempts` table before it sends, and refuses to send while an earlier attempt covering any of its seeds may have landed, whichever run, Retry or restore reached the send. The refusal is the new `AttestationAttemptOpenError`. An attempt closes when it is recorded, reverted, or the error shows nothing was sent (a rejected wallet prompt, insufficient funds, a used account nonce on a send without a pinned nonce key, a bundler validation failure other than AA25). A lost receipt or a send timeout leaves it open.
- `retryAttestations` and a restored publish go through the new state `reconcilingAttestations` before anything can send. An open attempt with a hash is read from the chain: a landed transaction is recorded and sends nothing, a reverted one is closed. **Breaking:** one that can't be settled (no hash saved, or no receipt) stops in the new non-final state `attestationOutcomeUnknown`, with `AttestationOutcomeUnknownError` holding the attempt, and hosts should show it. `retryAttestations` looks again. The new `PublishManager.resolveAttestationAttempt(seedLocalId, { txHash } | { resend: true })` settles it; `resend` attests a second time if the transaction did land.
- A publish interrupted while attesting comes back from `restoreFromDb` through that state, using the restored context. It used to re-run the attestation actor on the input saved with it.
- A `multiPublish` sent as a UserOp uses a nonce key of its own, so repeating the send can't land twice, and a retry after a timeout or crash settles from EntryPoint with no hash: a landed UserOp is found and recorded, and one that hasn't landed is sent again under the same key. This covers `createManagedAccountTxSender`, `createPermissionlessTxSender`, and the thirdweb managed wallet from `getManagedAccountWallet`, which has a `getAccountNonce` override. New `SeedTxRequest.nonceKey` and `SeedTxSender.pinsNonceOn`; a custom sender that sets `pinsNonceOn` must honour `nonceKey`. Other accounts keep their attempts and stop at `attestationOutcomeUnknown` when unsure.
- A direct EAS publish journals each of its transactions the same way: the seed, version and property transactions each have an attempt, and the record ends it in one database transaction. A retry or restore records a landed one and sends what's left. One whose outcome can't be read stops at `attestationOutcomeUnknown`, unless its sender pins the nonce.
- A retry no longer attests a storage transaction it already recorded. `getPublishPayload` in patch mode skips an uploaded storage transaction when the property's uid and value already hold it.
- New `PublishManager.getRestoreStatus()` and `onRestoreStatus(listener)` say whether in-progress publishes were restored: `pending`, `restored`, `dbNotReady` or `failed` with the error, plus `unreadableSeedLocalIds` for saved publishes that can't be parsed. The type is exported as `PublishRestoreStatus`. `restoreFromDb` used to end silently when the database wasn't ready in 60 seconds or restore threw. It now also restores whenever the database does arrive, beside any publishes started in the meantime, which it leaves alone.
- A publish fails when a seed uid can't be written, on both paths. It used to log the failure and reach `success`, and the next Publish from a fresh load attested a second Seed.

### Commits

#### Breaking

- read uploads as disk-backed Blobs (c8ef0992)

#### Features

- findPublishByNonceKey returns the Seed uid with modelName (5e23fef2)
- host-supplied nonce key for attestation UserOps (a6e95797)
- codes on the attempt errors and the changed-upload error (0246ae41)
- anchorArchive resumes without paying for uploads twice (8aa1afa3)
- report restore outcomes, and restore when the database arrives (0968d9a0)
- journal each direct EAS transaction (c458a58d)
- pin each UserOp attempt to its own EntryPoint nonce key (5d9fbee8)
- reconcile open attempts before any retry or restore sends (ec41d7f5)
- journal attestation sends, refuse one that may double-attest (7243e1a0)
- anchorArchive, a bag on Arweave attested on its Version (a4acb5ee)

#### Fixes

- record a landed multiPublish once, from its receipt (6fe1a60d)
- refuse a publish too large for one transaction before simulating (c2417091)

#### Other

- archive: exportArchive moves from the SDK into archive (38df2da0)
- ADR 0030 and recovery docs for attestation attempts (c8cc9b3f)

## 0.8.0 (2026-10-30)

- A publish run created with no wallet takes the registered wallet in `checking`, as the attestation steps do, so a wallet registered after the run starts gets the EAS schema check. `checking` used to skip the check and the attestation steps failed with "Wallet session is missing". With no wallet at all, `checking` fails with the new `PublishWalletMissingError` (code `PUBLISH_WALLET_MISSING`) before anything is uploaded.
- **Breaking:** `ensureAutomationSessionKey` requires `expiresAt`, and refuses a time that has passed. There is no ten-year default.
- **Breaking:** `enrollPublishAutomation` defaults to a 90-day key and `PublishAuthorization`, down from 365 days. Enroll again before the end to renew.
- **Breaking:** `enrollPublishAutomation` fails with the new `AUTOMATION_ACCOUNT_FUNDED` code, before sending anything, when the account's balance plus EntryPoint deposit is above the new `maxAutomationExposureWei` config (default 0.001 ETH). Raise it to enroll an account that holds ETH on purpose. When the balance can't be read, enroll fails with `MODULAR_SIGNER_ACTIVATION_FAILED`, before sending anything. An automation publish over the limit logs a warning and goes ahead.
- **Breaking:** an automation publish refuses a session key approved for anything besides the configured executor, including the zero address, with `MODULAR_SIGNER_ACTIVATION_FAILED`. `enrollPublishAutomation` replaces such a key's targets.
- `ensureAutomationSessionKey` sends a grant whenever the key's end or targets differ from the request. Enrolling an active key used to attest the new end and leave the key on its old one.
- A signed session-key grant can be sent for one hour, down from ten years.
- A publish reads what it created from the `Attested` events of the publishing account on the configured EAS, on every route, including `attestPublishedBy`, `attestDomainOwnership` and `attestPublishAuthorization`. `CreatedAttestation` and `SeedPublished` are no longer read, so logs from other UserOps in the same bundle transaction can't be recorded as this publish's uids.
- `multiPublish` is sent with `msg.value` equal to the sum of the attestations' `value` fields, as the contracts now require on both paths. `encodeMultiPublish` sets `value` from the batch, and an automation publish with a non-zero total fails with `AUTOMATION_PREFLIGHT_FAILED` before anything is sent, because session keys are granted no native value. `PublishValueMismatch` is decoded in revert messages.
- The EIP-7702 sender works on an EOA's first UserOp. It sent viem's stub authorization, which bundlers reject (Alto: "recovered signer address does not match"), so no undelegated EOA could send through it. It now signs a real authorization once, on the first send. `SeedSigner` has an optional `signAuthorization`, implemented by `fromEthersWallet` and local viem accounts. Browser wallets don't expose it over EIP-1193, so `fromEip1193Provider`, `fromViemWalletClient` and `fromPrivyWallet` take a `signAuthorization` option for a wallet vendor's own call. Without one, an undelegated EOA's first send fails with an error that says so, before anything reaches the bundler.
- A contract publish refuses a `bytes32` or `bytes32[]` property holding a reference placeholder that no reference fills, before anything is sent. The contract would attest it as data.
- An automation publish whose session key isn't approved for the configured executor fails with `MODULAR_SIGNER_ACTIVATION_FAILED` before anything is sent, and the message says to run `enrollPublishAutomation` again, which grants it. It used to pass the simulation and fail validation at the bundler.
- `disconnectPublishWallet()` works before publish is configured, as `clearInAppPublishSession()` does: it records the Disconnect and clears the publish wallet. It threw from `getPublishConfig()` after setting the flag, leaving the tokens and the wallet in place. Without a `thirdwebClientId` the default token key is left.
- `ConnectButton` waits for the disconnect before stopping publishes, and a failed disconnect is logged and still stops them. The rejection was unhandled.
- New `fromViemWalletClient(walletClient, { chain?, kind? })` builds a `PublishWallet` from a viem `WalletClient` with an account, such as wagmi's `useWalletClient()` and the kits built on wagmi (RainbowKit, ConnectKit, Reown AppKit). It signs messages and typed data and sends transactions through the client; the user pays gas. `fromEip1193Provider` now builds on it and also takes `kind`.
- New `fromPrivyWallet(wallet, { chain?, kind? })` builds a `PublishWallet` from a Privy wallet (`useWallets()` in `@privy-io/react-auth`, embedded or external). It switches the wallet to the publish chain when it is on another, then takes its EIP-1193 provider. The package doesn't depend on Privy; `PrivyEthereumWalletLike` declares the fields it reads.
- A contract publish first checks that the account routes the `multiPublish` this package sends (the executor module: that its bytecode has it), and fails with `ManagedAccountPublishError` code `MULTI_PUBLISH_NOT_ROUTED` naming both selectors when it doesn't, instead of a Router revert. New exports `MULTI_PUBLISH_SELECTOR` (`0xa1263421`) and `assertMultiPublishRouted(target, { executorModule })`, for deploy checks such as `seed:verify-live` to confirm the contracts route what the installed SDK sends.
- A contract publish is sent with its gas estimate plus 30%, made from the sending account after the simulation passes, instead of a fixed 5,000,000. When the estimate can't be made it falls back to 5,000,000. One that needs more gas than a block holds fails with `ManagedAccountPublishError` code `PUBLISH_TOO_LARGE` before anything is sent. `encodeMultiPublish` callers that pass no `gas` get none.
- A reverted publish names the contracts' new reference errors (`PlaceholderMismatch`, `ListElementOutOfBounds`, `InvalidRelationEncoding`, `InvalidListEncoding`, `ElementIndexOnSingleRelation`) with their arguments. `PublishTargetAlreadyAttested` and `UnknownPublishLocalId` are no longer decoded.
- A publish through the contract attests both sides of a cycle between drafts (A ↔ B, or a draft pointing back at the published item) in one transaction. The side reached last was left out and attested by its item's next publish. Direct EAS still leaves it out. `checking` validates with the route's handling, and again after deploying a new smart account.
- **Breaking:** publishing through a managed account or the executor module calls the three-phase `multiPublish` (selector `0xa1263421`), which contracts from before it don't route: the Router reverts with "function does not exist". This release needs the contracts deployed with it, and earlier releases stop working against those contracts. `encodeMultiPublish` takes `listElement` and `elementIndex` on each `propertiesToUpdate` entry and writes the contract's placeholder, `bytes32(sourceIndex + 1)`, into every slot a reference fills. Before sending it refuses what the contract would revert on (a target property missing, attested twice, not a single `bytes32` or `bytes32[]`, a list index out of range, two references to one slot), and a payload that still attests the local id of a request in the batch that no reference fills, which the contract would attest as-is.
- A publish with draft relations, storage seeds or list members goes out as one transaction. The contract creates every seed before it attests any property, so `createAttestations` no longer sends one transaction per request for them.
- The direct-to-EAS error for a reference to an earlier request no longer names `PublishTargetAlreadyAttested`, which the contracts removed.
- **Breaking:** a publish whose uploads add up to more than 25 MiB fails with the new `UploadNeedsConfirmError` unless it is given `confirmUpload: true`, and one over 100 MiB fails with the new `UploadTooLargeError`. `UploadNeedsConfirmError` is also thrown below 25 MiB when the publish's estimated peak memory, 7 times its upload bytes, is over a quarter of the device memory `navigator.deviceMemory` reports. Both are thrown in the `checking` step from file sizes, before EAS schemas are registered or any file is read, and `item.publish()` rejects with them as they are. A browser publish holds about 7 copies of its upload bytes in memory and a 1 GB publish failed reading from OPFS, so a large publish froze the page or failed late. New `PublishConfig` options `maxUploadBytes`, `confirmUploadAboveBytes` and `uplinkBitsPerSecond`, and `CreatePublishOptions` `maxUploadBytes` and `confirmUpload`; `Infinity` turns a limit off. Each error carries an `estimate` (`UploadEstimate`).
- `estimatePublishCost` returns `upload`: `uploadBytes`, `uploadCount`, `largestUploadBytes`, `uploadSeconds` at `uplinkBitsPerSecond` (default 5 Mbit/s), `memory` (`peakBytes`, `deviceMemoryBytes` from `navigator.deviceMemory`, `risk`), the limits, and `tooLarge` / `requiresConfirm`. New `estimateUpload(work, limits)` computes it from a work summary; `DEFAULT_MAX_UPLOAD_BYTES`, `DEFAULT_CONFIRM_UPLOAD_ABOVE_BYTES`, `DEFAULT_UPLINK_BITS_PER_SECOND` and `PUBLISH_MEMORY_MULTIPLIER` are exported.
- `@seedprotocol/publish` no longer imports `thirdweb` when it loads. `revokeAttestations`, which `config.ts` imports, loaded the Thirdweb account adapter statically for its fallback, so an app without the optional `thirdweb` peer failed to import the package. The adapter now loads only when that fallback runs. `scripts/check-publish-core-no-thirdweb.js` fails the build when the core entry reaches `thirdweb` through a static import again.
- With `useModularExecutor`, `ensureWalletThenPublish` publishes with a registered wallet that sends as its `publisherAddress` while its signer is a different address (for example `createManagedAccountTxSender` as the sender, `kind: 'modular'`). It handed every publish in that mode to the Thirdweb `ensureSmartWalletThenPublish`. Other registrations, including ConnectButton's in-app EOA, still go there.
- **Breaking:** `ensureExecutorModuleInstalled(account, getAdmin, config)` takes a function returning the account's admin EOA as a `PublishWallet` that sends from itself, called only when an install has to be sent. The second argument was a thirdweb `Account` it ignored. The `/thirdweb` version takes `undefined` there for the connected in-app admin EOA. The core version is now exported from `@seedprotocol/publish`.
- **Breaking:** `enrollPublishAutomation` and `revokePublishAutomation` are exported from `@seedprotocol/publish` without the Thirdweb SDK, and there `userWallet` is required: a wallet that sends as the ManagedAccount, whose signer is an admin EOA. Enroll takes `admin`, the admin EOA sending from itself, for an executor install; without it an install fails with `EXECUTOR_MODULE_NOT_INSTALLED`. Both refuse a `userWallet` that sends from another address with `MANAGED_ACCOUNT_UNAVAILABLE`, before sending anything; enroll used to grant the session key and then fail to attest. The `/thirdweb` versions default `userWallet` to the connected managed in-app wallet and `admin` to its in-app admin EOA, as before.
- With `useModularExecutor`, a publish wallet whose `txSender.address` is the publishing address, whose `signer.address` is another address, and whose `kind` isn't `'eoa'` (for example `createManagedAccountTxSender` as the sender, `kind: 'modular'`) publishes through that wallet. Publish ran the Thirdweb in-app wallet prep and replaced the wallet for every publish in that mode. The publish actor now loads the Thirdweb prep only when it runs it.
- New `createManagedAccountTxSender({ signer, bundlerUrl, paymasterUrl?, sponsored?, managedAddress?, factoryAddress?, entryPointAddress?, estimateFeesPerGas? })`: a `SeedTxSender` that sends UserOps from a Seed ManagedAccount through any EntryPoint v0.6 bundler with no Thirdweb SDK (permissionless `toThirdwebSmartAccount`). The signer is an admin EOA or a session key the account granted. It raises the bundler's `callGasLimit` estimate by `CALL_GAS_HEADROOM_BPS` (or to `tx.gas` when larger) before the paymaster signs, as `seedPaymaster` does on the Thirdweb path. A first UserOp from a counterfactual account deploys it.
- The permissionless EIP-7702 sender asks its paymaster with viem's ERC-7677 paymaster client instead of permissionless's Pimlico client, and takes fees from the bundler's `pimlico_getUserOperationGasPrice` only when the bundler answers that method, falling back to the chain's estimate. A bundler without the method failed every send before.
- `CALL_GAS_HEADROOM_BPS` is exported from `@seedprotocol/publish` as well as `/thirdweb`.
- **Breaking:** `ensureAutomationSessionKey` and `removeAutomationSessionKey` no longer use the Thirdweb SDK and take `admin: PublishWallet`. `admin.signer`, an admin EOA of the ManagedAccount, signs the `setPermissionsForSigner` request; `admin.txSender` sends it, and since the account accepts an admin-signed request from any sender, that can be the admin EOA itself or a relayer. A signer that isn't an admin fails with `MODULAR_SIGNER_ACTIVATION_FAILED` naming the address, before anything is sent; the account would revert with a bare `!sig`. Both, with `isAutomationSessionActive`, are now exported from `@seedprotocol/publish`. The `/thirdweb` versions keep `admin` optional and default it to the connected managed in-app wallet, as before. `removeAutomationSessionKey` sends nothing for an undeployed account.
- `enrollPublishAutomation` and `revokePublishAutomation` add and remove the session key with `userWallet` when one is given. They used the connected managed in-app wallet for the key whatever `userWallet` was.
- **Breaking:** removed `ensureManagedSignerSessionKey`, `defaultApprovedTargetsForModularPublish` and `toThirdwebSessionKeyPermissions` from `@seedprotocol/publish/thirdweb`. The first two were deprecated: interactive publishing needs no session key. Use `ensureAutomationSessionKey` for a server-held key.
- `SeedSigner` has an optional `signTypedData` (EIP-712, `eth_signTypedData_v4`), implemented by `fromEthersWallet`, `fromEip1193Provider` and `fromThirdwebAccount`. The permissionless EIP-7702 sender forwards its account's `signTypedData` to it; it threw before.

### Commits

#### Breaking

- enroll, revoke and executor install take wallets in core (23cfa735)
- session-key grants without the Thirdweb SDK (404e413b)

#### Features

- refuse session keys not approved for the executor (4a869493; its replaced-executor migration was dropped in 2d39289f)
- viem WalletClient and Privy wallet adapters (6bded987)
- name a contracts/SDK version mismatch before simulating a publish (6faea8ba)
- estimate a contract publish's gas instead of a fixed 5,000,000 (a27a608f)
- decode the three-phase multiPublish's reference errors (1c8bb4e8)
- sdk: a contract publish attests both sides of a draft cycle (22e657e4)
- ManagedAccount UserOp sender without the Thirdweb SDK (2f105925)
- publish the whole graph in one multiPublish transaction (1d1c3188)
- encode the three-phase multiPublish (0xa1263421) with source-index placeholders (83bc5b73)
- optional SeedSigner.signTypedData on the built-in adapters (8e885c27)
- upload size limit, confirm step and upload estimate (68a833f1)

#### Fixes

- check schemas with the registered wallet, refuse a run with none (63a21e02)
- renew session keys, limit them to the executor, refuse funded accounts at enroll (00c65dd4)
- drop the stale-executor migration, refuse unfilled placeholders, name PublishValueMismatch (2d39289f)
- sign the EIP-7702 authorization on an EOA's first UserOp (ae71b8e2)
- read publish results from the account's Attested events (147bbff1)
- send the batch's value and drop the replaced-executor uninstall (440d267e)
- disconnect works before config; ConnectButton waits for it before stopping publishes (089754e3)
- core entry no longer imports thirdweb at load (d1e5c962)

#### Other

- wallet guide and ADR 0027 (b144add9)

## 0.7.13 (2026-10-29)

- Creating attestations no longer checks EAS schemas a second time. `createAttestations` and `createAttestationsDirectToEas` called `ensureEasSchemasForItem` again after the `checking` state had run it for the same item and wallet. Every run passes `checking` first, and a restored run was persisted past it.
- `persistSeedUidSafely` clears its 15 s timeout once the write settles. The timer stayed armed after a successful write, keeping the process alive and rejecting a promise nobody read 15 s later.
- New `clearInAppPublishSession()` in `@seedprotocol/publish/thirdweb` removes the in-app wallet session this package stores: every `seedProtocol:inAppPublish:` localStorage key, thirdweb's default `walletToken-{clientId}` key that `ConnectButton`'s token sync mirrors, and the Disconnect flag in sessionStorage. It also clears the registered publish wallet. For a "start fresh" action beside the SDK's `client.resetLocalData()`, which leaves localStorage alone.
- New `ensureEasSchemasForModels(modelNames, account, { schemaName, followRefs, dryRun, managedAddress })` registers the EAS schemas a publish of items of those models can attest under, read from the loaded model definitions with no item: each model, every property (list relations as `<singular>_<ref>_ids`), the storage models (Image, File, Html) its storage-seed properties reach with their properties, and `string storage_transaction_id`. `followRefs` (default true) also covers the models relation and list properties name, each once. It returns `{ missing, registered }`; with `dryRun` it sends nothing. With everything registered it only reads. An owner calls it so an automation key, which can't register schemas, finds them; a schema version that adds a property needs one more call.
- New `EasSchemasNotRegisteredError` (`code: 'EAS_SCHEMAS_NOT_REGISTERED'`, `missing: string[]`), thrown by `ensureEasSchemasForItem` and `ensureEasSchemasForModels` when an automation key meets missing schemas. It lists every missing definition, checked before anything is sent; the plain `Error` it replaces named the first one found. The message now points to `ensureEasSchemasForModels`. A publish run's `checkingFailed` error is this instance.
- `ensureEasSchemasForItem` checks every schema before registering any, and returns `{ missing, registered }`.
- A contract publish records each request's version uid and property uids in one transaction (the SDK's `recordPublishRequest`). They were separate writes, so a reader between them, such as `getPublishPendingDiff` on a change-feed dispatch after a first publish, saw the version published and every property still pending. The direct-to-EAS path still records the version when its own transaction confirms, since the properties go in a later one.
- `ensureEasSchemasForItem` asks only for the schemas a publish of the item attests: each seed's own model, properties with a value or with an empty value that removes a live attestation (ADR 0021), and `string storage_transaction_id` for a seed that uploads a file. It asked for every property of every model in the publish graph, set or not, plus the model of every relation, so an automation run failed on a schema nothing would attest under (an Image draft with no alt text stopped on `string alt`), and an owner publish registered schemas no attestation used.
- Publish passes the attesting address to the SDK when it records property attestations, so those rows name it as publisher (see the SDK changelog).
- The package no longer ships declarations for its `.tsx` tests (`dist/react/useSeedWallet.test.d.ts`, `dist/hooks/usePublishCostEstimate.test.d.ts`): the build excludes `src/**/*.test.tsx` as well as `*.test.ts`.
- New `disconnectPublishWallet()` and `markPublishWalletConnected()` in `@seedprotocol/publish/thirdweb`. `disconnectPublishWallet` removes the in-app auth token from thirdweb's default `walletToken-{clientId}` key and the `seedProtocol:inAppPublish:` one, clears the registered publish wallet, and stops `ConnectButton`'s token sync from copying a default-key token back to the prefixed key until `markPublishWalletConnected` runs. `ConnectButton` calls them on disconnect and connect. thirdweb's `logout` removed only the prefixed key, so the next sync restored the session from the default key and a reload signed back in a user who had chosen Disconnect, with the JWT still in localStorage.
- New `describePublishRun(value)`: the display phase of a publish machine value (`preparing`, `uploading`, `attesting`, `retracting`, `done`, `failed` or `stopped`), whether the run waits for `retry` (`awaitingRetry`), and whether it has ended (`terminal`). Every state of the publish machine is mapped; no value or an unknown one reads as `preparing`, not terminal.
- `useItemPublishStatus().isActive` is false once the run's value is terminal (`success`, `failure`, `stopping`). It was true with a `success` or `failure` value while the final save was written, because the run stays in `publishProcesses` until that save finishes, and while the row still read `in_progress`. A run waiting for `retry` stays active.

### Commits

#### Features

- clearInAppPublishSession removes the stored in-app wallet session (f12a2e5a)
- ensureEasSchemasForModels registers a model's EAS schemas without an item (e9baae43)
- sdk: an edit back to the attested value leaves no draft (6f39e4e8)

#### Fixes

- skip the second EAS schema check in attestations; clear the persistSeedUid timeout (52ab8d28)
- ensureEasSchemasForItem asks only for schemas the publish attests (43196475)
- sdk: publish records the attester as publisher on draft rows (1d07b478)
- build excludes .tsx tests, so no test declarations ship (b85f1342)
- useItemPublishStatus isActive is false once the run is terminal; add describePublishRun (fa21fdf1)
- Disconnect removes the in-app token so sync can't restore it (d4e51c63)

## 0.7.12 (2026-10-27)

- `PublishProvider` (both entries) takes `seedConfig`, `addresses` and `onInitError` and passes them to the `SeedProvider` it renders, which initializes the Seed client when `seedConfig` is set (decision D25). It passed only the QueryClient, so the client had to be started some other way (`client.init`, `SeedClientGate`).
- The published `.d.ts` files resolve under `moduleResolution: node16` and `nodenext`: relative imports carry `.js` (or `/index.js`), and the `~/` imports kept from the source's path alias are relative. Eight declarations imported `~/…` paths, which no consumer resolves, so types such as `SeedSigner` in their signatures were errors.
- A tab that opens while another tab is uploading no longer marks that publish `interrupted`. `restoreFromDb` takes the publish lock before deciding a row can't be resumed, and gives it back after marking an abandoned one. It marked the other tab's live publish, whose later progress saves were then skipped as stale.
- `uploadApiBaseUrl` is optional in `PublishConfig`; it is still required unless `payment.storage` is `'user'`, which `initPublish` checks. The resolved config's is `''` when unset.
- `MissingSignedDataItemsError` is exported, so a resumed publish's upload failure can be matched with `instanceof` as well as `code: 'SIGNED_DATA_ITEMS_MISSING'`.
- Cost estimates measure charged bytes on the signed data items (each upload plus its ANS-104 header and tags), as Turbo and the bundler charge them. An upload just under Turbo's free size was estimated free though its signed data item is charged.
- With user-paid storage, `estimatePublishCost` reads Turbo's free data item size from its `/v1/info` (cached 10 minutes per upload URL) and falls back to 102,400 bytes when Turbo doesn't answer. It always used 102,400; Turbo reports 107,520. Estimates report it as `arweave.freeBytes`, and where uploads go as `arweave.uploadTo`.
- `watchPublishCost`'s built-in price refresh keeps the estimate's gas, charged bytes, payers, upload target and testnet, and applies the new rates (new `repricePublishCostEstimate`). It recomputed with only `evmUserPays`, so a Turbo or testnet estimate was repriced as an upload-API mainnet one.
- `PublishWorkSummary` declares `revocationCount`, which the SDK's `summarizePublishWork` returns, and `heuristicPublishGas` counts each revocation (`PUBLISH_GAS_HEURISTICS.REVOCATION`, 35,000 gas, not measured). A publish that retracts properties was under-estimated.
- `usePublishCostEstimate` shows a `previousEstimate` passed in its options until the first estimate arrives. The hook replaced it with its own, null for a new item.
- `createPublish` picks the data item signer for every entry point: the caller's `dataItemSigner`, else the config's, else the registered session's `dataItemSigner` when that session publishes as the address, else the wallet's own signer unless it is `kind: 'smart'`. `PublishManager.createPublish` called directly set none, so a bundler or Turbo publish failed at signing; `item.publish()` let the session's default override a configured `dataItemSigner`.
- New `PublishWalletKind` `'modular'`: the modular executor's in-app EOA (EIP-7702), which publishes as the user's ManagedAccount. `ConnectButton` and `ensureSmartWalletThenPublish` register it with that kind; they said `'smart'`, which tells publish the signer can't sign data items. Direct EAS refuses `'modular'` like `'smart'`.
- With `useModularExecutor`, `ensureSmartWalletThenPublish` signs data items with the registered session's `dataItemSigner`. It used the in-app account's signer, so a session registered with a different signer was ignored.
- Without `useModularExecutor` and with no registered session, `ensureSmartWalletThenPublish` signs data items with the connected account when it is the smart wallet's admin EOA. It had no signer, and bundler publishes failed at signing.
- `useSeedWallet().connect` registers the wallet's `kind`. The session had none, so `checking` refused a direct-EAS publish from an EIP-1193 or ethers wallet as `unknown_wallet_kind` unless `useDirectEas` was set.
- `checking` refuses a wallet that can't revoke a pending retraction, and a publish with no publisher address, before it registers EAS schemas. A refused publish paid for the schema registrations first. Validation still runs after registration, since it builds the payload from the schema uids.
- Every publish holds its item until the publish actor stops (success, failure, or stopped by the manager): `createPublish` takes the hold, so `ensureWalletThenPublish`, `PublishManager.createPublish` and direct callers get it, not only `item.publish()`. An item a caller found with `Item.find()` (no hold) unloaded after the SDK's grace period, mid-publish.
- A publish whose revocation of retracted properties fails rejects with the new `PublishRetractionError` (`code: 'PUBLISH_RETRACTION_FAILED'`), saying the new attestations are in place and that `PublishManager.retryAttestations(seedLocalId)` sends the revocation again. It rejected with the attestation-failure message.
- New `htmlArweaveRefs` option (`initPublish` config and `createPublish`/`item.publish()` options, ADR 0025): `'gateway'` (default) writes `https://<public gateway>/raw/<id>` into published Html, as before; `'ar'` writes `ar://<id>`, which needs no gateway but loads only in a Seed reader (`SeedHtml`, the SDK's Html value, query hydration).

### Commits

#### Features

- PublishProvider passes seedConfig, addresses and onInitError to SeedProvider (D25) (df1fb08c)
- sdk: htmlArweaveRefs: 'ar' publishes ar://<id> links in Html (936db56e)

#### Fixes

- restoreFromDb locks before marking interrupted; optional uploadApiBaseUrl; export MissingSignedDataItemsError (e0966829)
- cost estimates size signed data items, read Turbo's free size, keep flags on reprice (e5ba0c07)
- createPublish defaults the data item signer; 'modular' wallet kind; useSeedWallet keeps kind (70fe3105)
- refuse unrevokable retractions and missing addresses before registering schemas (2e4fc2ed)
- every publish holds its item; retraction failures get their own error (a2bccc22)

#### Other

- Phase H text fixes (1bb65ae8)

## 0.7.11 (2026-10-24)

- **Breaking:** `configurePublish` (an alias of `initPublish`) and `SEED_PROTOCOL_CONTRACT_ADDRESS_OP_SEPOLIA` (the deprecated name of `MULTI_PUBLISH_ABI_REFERENCE_ADDRESS_OP_SEPOLIA`) are removed.
- `assessPublishAuthorizationLive` reports a revoked grant as `'revoked'`; it returned `'valid'`. It and `assertStorageBoundToIdentity` now see the grant's EAS `expirationTime`, so a grant past it is `'expired'` and no longer binds a data item owner.
- `enrollPublishAutomation` defaults `expiresAt` to 365 days from now and gives the session key and the PublishAuthorization the same value. Before, a call without `expiresAt` added a session key with no expiry.
- `attestPublishAuthorization` throws when `wallet` isn't the `identity` account.
- `attestPublishAuthorization`, `attestPublishedBy` and `attestDomainOwnership` check their inputs before registering or naming a schema, so a bad call sends no transactions.

### Commits

#### Breaking

- sdk, eas, arweave: remove deprecated aliases (4d349091)

#### Fixes

- eas, sdk: one store for property schema uids, read by every resolver (0ea6562b)
- eas: enforce publish authorization revocation and expiry; validate attest inputs first (ce535cbe)

#### Other

- describe the gateway tunnel upstream generically (8ea5874e)

## 0.7.10 (2026-10-24)

- `publishItem` (the executor behind `item.publish()`) holds the item until the publish settles, so an item the caller looked up without a hold doesn't unload mid-publish after the SDK's grace period. The publish steps that look an item up themselves take an explicit hold (`Item.find({ hold: true })`), since `find` no longer holds by default.
- `watchPublishCost` re-estimates after writes to the item's seed, version and property rows, through the SDK's change feed, where one runs (the browser). It compared the loaded property instances' values on every item update, so it missed edits made in another tab or to rows the loaded item hadn't read. In Node, which has no change feed, it still compares the loaded values. The new `watchRows` option replaces how rows are watched.
- A publish restored from its saved record releases the Item it loads to create attestations once the step finishes or fails, on the multiPublish path too (the direct-EAS path already did). The item stayed held, so it was never unloaded. The lookup that waits for that item now runs one `Item.find` at a time; overlapping lookups each took a hold and only one was returned.
- `usePublishCostEstimate` keeps showing the last estimate (as `isStale`) when it gets a new Item instance for the same `seedLocalId` and `publishMode`, until the new watcher's first estimate arrives. It showed `null` in between. `watchPublishCost` takes the estimate to start from as `previousEstimate`.
- `watchPublishCost` retries a failed first estimate once after 5 s (`firstEstimateRetryMs`, 0 turns it off) and stays `isEstimating` until the retry settles. A failed first estimate left `estimate` null until the item changed or `refresh()` was called.

### Commits

#### Features

- sdk: unload grace period and no-hold lookups by default (504f56dc)

#### Fixes

- build: pin @types/bun to 1.4.3 (0dd3ed34)
- createAttestations releases the item it reloads (4fc2ab6f)
- watchPublishCost re-estimates on row writes (0b1d44ac)
- keep the cost estimate across a new Item instance, retry a failed first estimate (6d00fd2d)

## 0.7.9 (2026-10-22)

- `ensureEasSchemasForItem` registers the schemas of every seed the publish attests from the SDK's `getPublishGraph`, each definition once. It walked each related item's subtree again for every item that referred to it.
- Recording passes each request's `versionLocalId` to `updateVersionUid` and each attestation's `_attestedValue` to `applyPropertyAttestationUidsFromPublish`, so both update the rows the payload was built from.
- The data-item steps and `itemNeedsArweaveUpload` read uploads from rows: a publish restored from its saved record no longer loads the item first.
- Before registering a property schema, publish looks for one with the exact definition (`getEasSchemaUidForExactDefinition`). It looked List properties up by name and others through the SDK's `getEasSchemaForItemProperty`, which is removed.
- Publish revokes the attestations of retracted properties (`property.clear({ retract: true })`, ADR 0021) in a new `revokingRetractedProperties` state after the attestations, from the seed's attester. An EOA publisher signs a second transaction. A failed revocation leaves the publish in `retractionFailureRecoverable`, where `retry` sends it again; the next Publish also sends whatever is still live. `checking` fails before anything is attested when the wallet can't revoke (an automation session key, or a seed attested by the executor module).
- `item.unpublish()` revokes the seed attestation before its versions and properties. A sync that runs between the batches then sees the seed revoked and keeps the item's last values, instead of storing its revoked properties as retracted.

### Breaking

- **Publish only uploads data items.** The L1 path (an Arweave transaction the upload API reimbursed from its own wallet, then confirmed and uploaded in chunks) is removed. Files go to `${uploadApiBaseUrl}/api/upload/arweave/batch` as signed data items, or to Turbo with `payment: { storage: 'user' }`.
- `useArweaveBundler` is deprecated. `true` changes nothing; `false` makes `initPublish` throw `PublishPaymentConfigError`. Apps that left it unset now upload data items and need `signDataItems` or a `dataItemSigner` (at `createPublish` or in the config).
- Removed: the `signArweaveTransactions` and `arweaveJwk` options (config and `createPublish`), the `SerializedPublishUpload` and `ArweaveTransactionInfoResult` types, and the context fields `reimbursementTransactionId`, `reimbursementConfirmed`, `requestResponse`, `transactionKeys`, `uploaderState` and `currentTransactionIndex`.
- `resolvePublishPayment(...).storage.path` and a cost estimate's `arweave.path` are always `'bundler'`. `chargedUploadBytes(work, uploadTo)` drops its `path` argument; `combinePublishCostEstimate` still accepts `arweavePath: 'bundler'`.
- A publish saved mid-way through the L1 path (`creatingArweaveTransactions`, `sendingReimbursementRequest`, `pollingForConfirmation`, `uploadingData` or their `Phase2` states) is marked interrupted on restore instead of resuming; publish the item again.
- The L1-finalize worker no longer restores data item ids that publish 0.7.4 and earlier overwrote with L1 ids. Databases that old are recreated by `@seedprotocol/sdk` (minimum upgrade-from version 0.7.7).

### Commits

#### Breaking

- sdk: recreate databases older than 0.7.7, drop the legacy repairs (8bebbd1c)
- upload only data items, remove the L1 reimbursement path (51301c01)

#### Fixes

- sdk: record a publish uid on the row whose value was attested (6c43bdb4)

#### Other

- sdk: build publish from rows with one graph walk (T11) (9e67b723)
- eas, sdk: one EAS model-schema lookup and one model_uids rule (02e732aa)
- revoke retracted properties after attesting; unpublish revokes the seed first (62759057)
- Unload items the publish actors reload, and ensureEasSchemas' related items (deacc79f)

## 0.7.8 (2026-10-20)

No user-facing changes; released at the same version as the other packages.

## 0.7.7 (2026-10-18)

### Commits

#### Fixes

- direct-to-EAS refuses an update aimed at an earlier request (6f06bc28)
- sdk: record published list/relation values as the attested seed uids (076a6927)

## 0.7.6 (2026-10-17)

- Bundler and Turbo uploads no longer use the `Buffer` global, so publishing from a browser works without Node polyfills.

### Commits

#### Fixes

- retry attestation verification while the indexer lags (e6f641f3)
- upload data items without the Buffer global (ca361c32)

## 0.7.5 (2026-10-17)

### Breaking

- **Number properties register `string <name>` EAS schemas instead of `uint8 <name>`** (ADR 0010, through `@seedprotocol/sdk`'s data types). The first publish of a Number property after upgrading registers its new schema.
- **Direct EAS needs a wallet that says it is an EOA.** Without `useDirectEas`, a publisher with no contract attests straight to EAS only when its `PublishWallet` has `kind: 'eoa'` and signs as the publisher. `fromEip1193Provider` and `fromEthersWallet` set `kind: 'eoa'`; `fromThirdwebAccount(account, { kind })` takes it, and `ConnectButton` and the managed-account helpers set it. A wallet without a kind uses its registered session's kind when the signer is the same, and is refused otherwise. To migrate a hand-built wallet, set `kind`, or set `useDirectEas` to attest directly anyway. (Before, admins were guessed through factory reads, which let an undeployed thirdweb smart wallet through.)
- **`initPublish` requires `uploadApiBaseUrl`** when the operator pays for storage (the default), and checks that it is an http(s) URL or a path from the page's origin.
- **`PublishManager.query(seedLocalId)` only reads.** It returns the publish's current snapshot. It used to stop the publish.
- **`ensureWalletThenPublish` / `ensureSmartWalletThenPublish`** wait for the publish to spawn (not to finish). `'started'` carries the actor as `publish`; a new `'already_publishing'` outcome means nothing started. `started` is deprecated and already resolved.

### Changed

- `useCanPublishItem` is `false` until its check finishes, and checks again when owned addresses change.
- `ConnectButton` stops running publishes only when another wallet takes over, not on every wallet sync.
- `pollForConfirmation` fails after 30 min, or after 12 failed status requests in a row.
- Cost estimates: an Arweave L1 upload is charged for at least 256 KiB, a bundle once, and Turbo uploads up to 100 KiB are free (`arweave.chargedBytes`). Gas on a testnet is priced at $0 (`evm.testnet`).
- Deprecated: `useLocalWalletAccount` (always `null`), and the `gatewayTransport` and `modularAccountModuleData` config fields (not read).
- **A new user's smart wallet is deployed on its first publish.** With the default `ConnectButton` (no `useModularExecutor`), an undeployed account used to be refused with `MANAGED_ACCOUNT_NOT_DEPLOYED`. `PublishWalletSession.deploy` deploys it; `ConnectButton` sets it.
- **Data items are signed by an EOA.** `PublishWalletSession.dataItemSigner` holds the key that signs Arweave data items; `ConnectButton` sets it to a smart wallet's admin EOA, and the publish helpers no longer default to a smart account's signer, whose signatures don't verify as data items. Data-item signing checks the signer's key is its address.
- **A bundler or Turbo publish restored after a reload no longer skips its upload.** Its signed data items aren't saved, so it can't resume mid-upload: restore marks it interrupted, to publish again. `uploadViaBundler` fails with `MissingSignedDataItemsError` instead of reporting an upload it didn't do.
- **Local storage ids stay the attested data item ids.** The L1-finalize worker no longer replaces them with the bundle's L1 id; ids it replaced are set back where the bundle has one file per version (`restoreDataItemIdsOverwrittenByL1`).
- **Html with embedded images gets its second pass on the direct-EAS route, and on L1 it's funded** (its own reimbursement request) instead of needing AR in the user's key.
- **EIP-7702 wallets attest directly after their first publish too:** a delegated EOA's code no longer counts as a deployed contract.

### Commits

#### Fixes

- a new user's smart wallet is deployed on its first publish (ef3090bb)
- EIP-7702 wallets keep attesting directly after their first publish (8880e2a8)
- Html with embedded images gets its second pass, funded (30f176ea)
- sdk: local storage ids stay the attested data item ids (50818a6d)
- data items are signed by an EOA, never a smart account (39d09be9)
- a resumed bundler or Turbo publish can't skip its upload (b72e3425)
- packages: internal peers use workspace:*, published as the exact version (d2730d9a)
- direct EAS only for wallets that say they are EOAs (c8605311)
- sdk: Arweave and testnet gas estimates; upload docs (b5873c52)
- provider init order, useCanPublishItem, dead config and hook (8a4b34f2)
- ensure*ThenPublish report started only once a publish spawned (a7a74ced)
- connect sync, query, confirmation polling and uploadApiBaseUrl (176de73c)
- packages: top-level types for legacy resolvers; query main -> Node build (12c51228)
- make @seedprotocol/sdk and @seedprotocol/react peer dependencies (09ce9e2d)

#### Other

- packages: audit feed, feed-hyper, gateway-hyper, mapping, publish, query READMEs (1a5d7ee4)
- packages: add sdk README, fix root README, add homepage/bugs metadata (3d89c932)

## 0.7.4 (2026-10-15)

### Commits

#### Features

- authorizePublish approves a publish before it spends (165481fa)
- users can pay for storage with Turbo credits (7d22873e)
- payment config and one resolution of who pays (f9fd4fe0)

#### Fixes

- ensureEasSchemas looks schemas up under the published name (1da9dc94)
- sdk, react: one easName for every name that reaches EAS (eec5ded5)
- disconnecting a wallet stops treating it as owned (d12c64c1)
- sdk: addresses saved by init are announced; connecting keeps watched addresses (a8029bcc)
- load the undeployed-account check only on the direct-EAS branch (b98ea731)
- refuse direct EAS for an undeployed smart account (ef06cf94)
- direct-EAS publish records each seed as it is attested (6819bb97)
- domain ownership attests what was proven and honours expiry (8c5ef8e3)
- revoke from the attester and skip already-revoked uids (220dcb0e)
- keep arweaveJwk and dataItemSigner out of saved publish snapshots (01d2d008)
- estimatePublishCost reports Arweave storage as not user-paid (0039b18d)
- estimatePublishCost reports who pays gas from the real sender (4655d738)

## 0.7.3 (2026-10-14)

### Commits

#### Features

- register publishItem as the executor behind item.publish() (79e461ec)

#### Other

- item.publish() needs @seedprotocol/publish (b90bc321)
- use the SDK's getPublishUploadData (fa8f2f84)

## 0.7.1 (2026-10-10)

### Commits

#### Features

- sdk: seed:property/<name> placeholders in Html resolve to the property's upload (ef4c28e9)

#### Fixes

- direct-to-EAS publish attests every list member's seed uid (9ff27038)
- sdk: publish the full graph of related drafts (c115dc30)

## 0.7.0 (2026-10-08)

### Commits

#### Features

- sdk: elect a leader tab for automatic EAS sync and the L1 worker (1d828074)
- sdk: record version revocations in versions.revoked_at (09649128)

#### Fixes

- resume each in-progress publish in one tab only (8d2c0d18)
- sdk: co-publish images embedded in related drafts' Html (0c47942e)
- direct-to-EAS publish records every request's own seed (0c4732ac)
- record every request of a one-transaction publish (a1875916)
- match each multiPublish request to its own receipt events (7505a50d)
- sdk: a patch publish's existing version uid is not recorded again (ecce0332)
- sdk: publishing a reference to an unpublished item fails (3c05c13c)
- sdk: propagate property revocations and replacements to stored metadata (13ddb58d)

## 0.6.10 (2026-10-04)

### Breaking

- **`waitForPublishReceipt` throws on a reverted transaction** (`PublishTransactionRevertedError`, with `transactionHash` and `receipt`). It used to return the reverted receipt, so callers treated a revert as success. Functions that return its receipt (`attestPublishAuthorization`, `revokePublishAuthorization`, domain ownership and publishedBy attest/revoke) now throw instead.
- **`ensureExecutorModuleInstalled` no longer calls `installModule` on thirdweb ModularCore accounts.** That path could never work: ModularCore installs modules by `delegatecall`, and the Seed executor is an ERC-7579 module without `getModuleConfig`. Accounts without the `SeedExecutorRouterExtension` are skipped, and `assertExecutorModuleReadyForAccount` reports why the executor can't act for them. `ensureExecutorModuleInstalled` now returns `{ status: 'skipped' | 'already-installed' }` or `{ status: 'installed', eas, transactionHash }`. `PublishConfig.modularAccountModuleData` is unused.

### Fixed

- **Sponsored managed-account UserOps running out of gas on large publishes:** thirdweb set `callGasLimit` to the bundler's estimate plus 50k, which tracks gas used, not gas required while the call runs (refunds are credited only at the end, and each nested call holds back 1/64). A large `multiPublish` on OP Sepolia needed about 1.08x that limit and failed with no revert reason. The sponsored managed wallet now sets thirdweb's `overrides.paymaster` hook to raise `callGasLimit` 1.2x (`CALL_GAS_HEADROOM_BPS`) before the paymaster signs, or to use the transaction's own `gas` if that's higher. EntryPoint v0.6 charges only for gas used. Unsponsored managed-account UserOps (`thirdweb.sponsorGas: false`) still use thirdweb's estimate.
- **`seedPaymaster(client, chain, bundlerUrl?)`** is exported from `@seedprotocol/publish/thirdweb` for smart wallets the SDK doesn't build, such as a server's `smartWallet()` with an automation session key: pass it as `overrides.paymaster` when `sponsorGas` is on.
- **Executor install race in `enrollPublishAutomation`:** turning on automation could fail with "The Seed executor is not installed for this ManagedAccount" right after a successful `installSeedExecutor`, because the follow-up `isInitialized` read hit a load-balanced RPC node that hadn't seen the block yet. The install is now confirmed from the receipt's `SeedExecutorInstalled` and `ModuleInitialized` logs, and the readiness check uses the EAS from that event instead of re-reading. When the executor was already installed, the `isInitialized` read is retried briefly. `ensureAutomationSessionKey` retries the `isActiveSigner` read after `addSessionKey` for the same reason.
- **Failed executor installs report why:** an install whose receipt lacks the install events (a reverted transaction, or a sponsored EIP-7702 relayer transaction that succeeded while the inner call reverted) throws `EXECUTOR_MODULE_NOT_INSTALLED` with the decoded revert reason, instead of a misleading "not installed" from the readiness check.

### Added

- **`readFactorySeedExecutor(factory?)`:** the executor and EAS that a ManagedAccount factory's `SeedExecutorRouterExtension` pins, or `null` when it routes none. Compare it with `modularAccountModuleContract` at startup instead of finding a stale address at the first publish or enroll.
- **`assertExecutorModuleReadyForAccount(address, { installedEas, readAttempts })`:** pass the EAS confirmed from an install receipt to skip the read, or retry a not-initialized read.

### Commits

#### Breaking

- confirm executor installs from the receipt, not a lagging read (e111c5d0)

#### Other

- Fixing gas estimation. v0.6.10 (d5b161a1)

## 0.6.9 (2026-10-03)

### Commits

#### Breaking

- encode multiPublish with publishIndex for SeedProtocolExtension (69318de1)

#### Other

- one multiPublish struct for the extension and the executor (ab765b75)

## 0.6.8 (2026-10-03)

### Fixed

- **List-of-relation EAS names:** a list relation such as `staff` (List → Identity) was attested as `bytes32[] staff` or `bytes32[] staff_identity_ids` depending on whether the model was loaded before the item. `getPublishPayload` and `ensureEasSchemasForItem` now derive the name from the property definition with `listRelationEasPropertyName` (exported from `@seedprotocol/sdk`) and ignore a cached `schemaUid` for list relations. `ensureEasSchemasForItem` refuses to register a list-relation schema that doesn't end in `_ids`. Locally, `createMetadata` writes list-relation rows under the storage name (`staffIdentityIds`), and an `ItemProperty` that receives its schema after construction moves to the storage name while `propertyName` stays `staff`. Already-published data (`author_identity_ids` and the like) is unchanged.
- **Missing property schemas fail publish validation:** when a property's EAS schema can't be found, `getPublishPayload` now reports `publish_schema_not_found` instead of attesting the value under the Version schema. Call `ensureEasSchemasForItem` first, as the publish flow already does.
- **`parseEasRelationPropertyName`** (`@seedprotocol/query`) pluralizes list names with `pluralize`: `staff_identity_ids` → `staff` (was `staffs`). Single relations return the singular (`cover_image_id` → `cover`).
- **Failed UserOps on the permissionless / EIP-7702 sender:** a UserOp that failed inside a successful bundle transaction was returned as a success, so publish went on with no attestations. It now throws with the decoded revert reason.
- **Readable publish failures:** every publish route now simulates `multiPublish` from the sending account before sending, and a call that would revert throws `PUBLISH_PREFLIGHT_FAILED` with the decoded Seed, EAS or `Error(string)` reason (automation keeps `AUTOMATION_PREFLIGHT_FAILED`). Outside automation, a simulation that can't run doesn't block the send. thirdweb's bare `UserOp failed at txHash: 0x…` (usually out of gas) and its undecodable custom-error message are rewritten to say what happened, as `ManagedAccountPublishError` with code `USEROP_FAILED_NO_REASON` (no revert reason; usually out of gas) or `USEROP_REVERTED`, keeping the original as `underlyingCause`. Failed UserOps on the permissionless sender use the same codes.
- **EAS schema lookup:** `ensureEasSchemasForItem` normalizes property data types (`html` → `Html`) before choosing the on-chain schema, so an existing `bytes32 html` schema is reused instead of registering `string html`. `normalizeDataType` is exported from `@seedprotocol/sdk`.
- **Automation schema registration:** session keys no longer send SchemaRegistry or EAS UserOps when a schema is missing. Publish fails first with `schema "…" is not registered; automation keys can't register schemas`. Register once with the owner wallet via `ensureEasSchemasForItem`.

### Commits

#### Features

- error codes for failed UserOps (72211c67)
- twin robustness and a twin.json config helper (b72399a9)
- local twin support and the contract rollout's client changes (65bbde80)
- verify the publish chain before writing; hold EAS sync until the chain is known (5f4fc0ee)
- sdk: record the EAS chain in the local DB and refuse cross-chain writes (7d8af9d5)
- sdk: read EAS from the configured chain and register base schemas on new chains (91e0290e)
- make the publish chain and EAS addresses configurable (811b8fc5)

#### Fixes

- attest list relations under one EAS name (55d6cbe2)
- readable UserOp failures and a pre-send check on every route (06f8674d)
- rollout and twin follow-ups from protocol review (415c9c1b)
- check executor module readiness before automation publish and revoke (4e8a4f8a)
- treat relations to published seed uids as already published (8133d761)
- normalize EAS schema types and refuse automation registration (b68fef38)

#### Other

- Lots of bug fixes (a3a7f146)

## 0.6.7 (2026-10-01)

_Also covers 0.6.4, 0.6.5, 0.6.6, published from commits in this range._

### Fixed

- **Publish automation on legacy ManagedAccounts:** `enrollPublishAutomation` no longer fails when the account is an ERC-7504 Router (`Router: function does not exist`) instead of ModularCore. Those accounts cannot `installModule`; enroll adds the module-only session key and attests the sidecar. ModularCore accounts still require the executor module to be installed.
- **First-time modular publish:** `isAutomationSessionActive` returns `false` when the ManagedAccount has no bytecode instead of throwing `MODULAR_SIGNER_ACTIVATION_FAILED` on viem `0x` / “not a contract”. Interactive first publish can reach `runModularExecutorPublishPrep` / `autoDeployManagedAccount`. Deployed-account RPC or `isActiveSigner` read failures still throw so unattended automation does not fall through to in-app bootstrap.

### Commits

#### Features

- add PublishedBy batch sidecar attest/revoke/query APIs (14233083)

#### Fixes

- support Node server publishes without a browser Thirdweb client (7ef2fe66)
- import listCreatedAttestationPairsFromReceipt for PublishedBy batch (4da2fc80)

#### Other

- Final edits (687d320b)
- Build fixes (15ab8cdc)
- Fixing Vite plugin bugs (59fad217)
- Fix first-publish failing when the ManagedAccount is still undeployed. (84a921d6)

## 0.6.3 (2026-09-25)

_Also covers 0.6.1, 0.6.2, published from commits in this range._

### Commits

#### Other

- Fixing item ownership bugs/gaps (2539c65c)
- Adding publish cost estimator tooling (6d2f170c)
- Fixing bug so uid doesn't depend on CreatedAttestation (5e64192b)

## 0.5.3 (2026-09-17)

_Also covers 0.5.2, published from commits in this range._

### Added

- **Publish automation grants:** ManagedAccount-hosted session keys (executor-module-only `approvedTargets`), `seedprotocol.publishAuthorization` sidecar, `enrollPublishAutomation` / `revokePublishAutomation`, and `assertStorageBoundToIdentity`. See `docs/PUBLISH_AUTOMATION.md`.
- **`prepareEasMultiRevoke`:** When `modularAccountModuleContract` is set, routes `multiRevoke` to the executor module so automation session keys can revoke as the ManagedAccount.
- **`resolveRevokeAccount` / `revokeAttestations`:** No longer hard-block ManagedAccount attesters; legacy module-attester path attempts ManagedAccount + executor revoke when configured.
- **Automation `multiPublish` path:** When the provided publish wallet signer is an active session key on the ManagedAccount, `createAttestations` keeps that wallet (no modular in-app bootstrap), routes `multiPublish` to the executor module (`routeToExecutorModule`), and uses read-only **`assertManagedAccountEasMatchesConfig`** (session keys cannot `setEas`).
- Dependency: `@seedprotocol/arweave` (workspace) for SDK-resolution stability when publish loads SDK revoke/sync paths.

### Added (Domain ownership)

- **Domain ownership tooling:** `createDomainOwnershipChallenge`, multi-resolver DNS TXT verify, RDAP snapshot via `rdapper`, `ensureDomainOwnershipSchema` / `attestDomainOwnership` / `revokeDomainOwnership`, `verifyAndAttestDomainOwnership`, and `assessDomainOwnershipLive`. See `docs/DOMAIN_OWNERSHIP.md`.
- Dependency: `@seedprotocol/eas`, `rdapper`.

### Commits

#### Features

- route automation session keys through the executor (5894cbc2)
- add ManagedAccount publish automation enrollment (db6d752f)

#### Other

- Add domain ownership DNS challenge, RDAP snapshot, and EAS sidecar tooling. (c51a1226)

## 0.5.1 (2026-08-29)

### Commits

#### Features

- add permissionless EIP-7702 sender for gasless publish (1c907e64)
- add EIP-1193 PublishWallet and useSeedWallet (fb5dfdab)
- make Thirdweb an optional peer behind /thirdweb (2bc918dc)
- resolve chain and RPC from PublishConfig (23b24b66)

#### Fixes

- sync in-app auth tokens for managed wallet connect (4e1caadf)
- sdk: guard BaseDb readiness before platform classes init (425883c3)

#### Other

- replace setPlatformClass with instance + static facade (0bca44b7)
- Fixing imports/exports (3869c666)
- document EIP-1193, permissionless, and Thirdweb recipes (221e007f)
- split SeedSigner and SeedTxSender (11c0d8e1)
- Decouple publish contract/tx layer via SeedSigner and viem. (537c0e15)

## 0.5.0

### Breaking

- **Thirdweb is optional.** Core `@seedprotocol/publish` no longer re-exports Thirdweb helpers, `ConnectButton`, or Thirdweb-backed wallet bootstrap APIs. Import them from **`@seedprotocol/publish/thirdweb`**.
- **`PublishConfig.thirdwebClientId`** is optional. When unset, **`rpcUrl`** is required.
- **`SeedSigner`** no longer includes `sendTransaction`. Use **`SeedTxSender`** / **`PublishWallet`** (`{ signer, txSender }`). Wrap Thirdweb Accounts with **`fromThirdwebAccount`** from the `/thirdweb` entry.
- Core **`PublishProvider`** no longer wraps **`ThirdwebProvider`**. Use `@seedprotocol/publish/thirdweb`’s `PublishProvider` for ConnectButton apps.

### Added

- **`SeedTxSender`**, **`PublishWallet`**, **`fromEthersWallet`** (returns `PublishWallet`), **`fromEip1193Provider`**, **`useSeedWallet`**, **`setPublishWallet` / `getPublishWallet`**.
- **`ensureWalletThenPublish`** for vendor-neutral publish entry (registry wallet + optional permissionless EIP-7702).
- **`createPermissionlessTxSender`** (permissionless `to7702SimpleSmartAccount`) with config fields **`bundlerUrl`**, **`paymasterUrl`**, **`accountMode`**, **`chain`**, **`rpcUrl`**.

## 0.4.31

### Fixed

- **First-time modular publish:** Restored automatic session-signer provisioning (`ensureManagedSignerSessionKey`) and unified modular bootstrap (`ensureModularPublishBootstrap`: signer → `setEas` → optional EIP-7702 fallback).
- **First-time non-modular publish:** `createAttestations` now runs `ensureManagedAccountEasConfigured` before `multiPublish` when `useModularExecutor` is false (required since v0.4.23 per-account routing).
- **EIP-7702 bootstrap:** `ensureEip7702ModularAccountReady` polls for on-chain bytecode after `deploySmartAccount` timeout before failing.

### Added

- **`ensureManagedSignerSessionKey`**, **`ensureModularPublishBootstrap`:** Exported helpers for custom publish entrypoints.
- **`MODULAR_SIGNER_ACTIVATION_FAILED`:** New `ManagedAccountPublishError` code when session-key setup fails.

## 0.4.24

### Added

- **`ensureManagedAccountEasConfigured`:** Before modular `multiPublish`, the publish actor ensures the ManagedAccount’s on-chain EAS address (`getEas` / `setEas`) matches resolved config; exported for custom publish flows.

## 0.4.23

### Breaking

- **Attestation routing:** EOAs (publisher `address` has no contract code on Optimism Sepolia) no longer use `multiPublish`. The publish machine sets `attestationStrategy` during `checking` and routes those publishers to **direct EAS** unless `useDirectEas: true` already applied. **`multiPublish`** runs only for **`useModularExecutor`** or when the publisher address is a **deployed** contract (e.g. ManagedAccount).
- **`resolvePublishRouting` (non-modular):** `txTargetAddress` is now the **publisher contract**, never the ABI reference deployment (`MULTI_PUBLISH_ABI_REFERENCE_ADDRESS_OP_SEPOLIA` / deprecated `SEED_PROTOCOL_CONTRACT_ADDRESS_OP_SEPOLIA`).
- **`defaultApprovedTargetsForModularPublish`:** The ABI reference address is **removed** from the default allowlist (managed + EAS + optional module only).
- **Modular publish gates:** Removed **`skipModularSignerAuthorizationGates`**, **`ensureActiveSigner`**, **`readModularPublishAuthorizationProbe`**, **`evaluateModularPublishAuthorization`**, **`canPublishAsModularSigner`**, **`ModularSignerPublishAuthorizationError`**, and **`isModularSignerPublishAuthorizationError`**. Modular executor publish no longer checks session-signer state on the managed account. Use **`ensureEip7702ModularAccountReady()`** (called from `createAttestations`) and **`getPublishConfig().autoDeployEip7702ModularAccount`** instead.
- **`ManagedAccountPublishError`:** Removed code **`MODULAR_SIGNER_PROVISIONING_FAILED`**.

### Added

- **`ensureEip7702ModularAccountReady`:** Verifies Optimism Sepolia bytecode at the in-app modular wallet address; optionally runs Thirdweb **`deploySmartAccount`** when **`autoDeployEip7702ModularAccount`** is true (default when **`useModularExecutor`** is on).
- **`autoDeployEip7702ModularAccount`:** Resolved publish config field; explicit **`true`/`false`** wins, otherwise defaults to **`useModularExecutor`**.
- **`Eip7702ModularAccountPublishError`** / **`isEip7702ModularAccountPublishError`:** Typed errors for missing modular wallet or EIP-7702 bootstrap failures.
- **`MULTI_PUBLISH_ABI_REFERENCE_ADDRESS_OP_SEPOLIA`:** Canonical name for the `0xcd8c…` deployment the `multiPublish` ABI was generated from. **`SEED_PROTOCOL_CONTRACT_ADDRESS_OP_SEPOLIA`** remains as a deprecated alias.

### Fixed

- **`checking`:** Failures (including RPC errors when verifying contract deployment) surface as **`checkingFailed`** instead of falling through to misleading success paths.

## 0.4.22

### Added

- **`getPublishConfig`:** Public export of the resolved config helper (same defaults and env resolution as internal publish flows). Use it in host apps for modular preflight gating; `usePublishConfig()` alone returns raw `PublishConfig` and does not reflect that resolution.

## 0.4.21

### Fixed

- **Modular executor routing:** `multiPublish` is again sent **to the connected user’s managed account** (`runModularExecutorPublishPrep().managedAddress`), not to the shared reference deployment at `SEED_PROTOCOL_CONTRACT_ADDRESS_OP_SEPOLIA` (`0xcd8c…`). Version 0.4.20 incorrectly used that constant as the modular `getContract` / transaction target for all users, collapsing on-chain identity to one account. Non-modular publish (`useModularExecutor: false`) is unchanged: it still targets that reference address.

### Added

- **`ManagedAccountPublishError`:** `Error.message` now appends a short summary of `underlyingCause` (via `stringifyUnderlyingCause`) so UIs that only display `message` are less likely to show `[object Object]`.
