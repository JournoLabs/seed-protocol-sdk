# Publish Automation Grants

SDK support for **ManagedAccount-hosted**, revocable publish/revoke automation. App developers (e.g. PermaPress) hold a session key; the user keeps the ManagedAccount identity and can revoke the grant at any time.

Modular-account-as-identity is **out of scope** for this version.

## Trust model

| Role | Address | Custody |
|------|---------|---------|
| **Identity / EAS attester** | User’s ManagedAccount | User only |
| **Automation session key** | App-generated secp256k1 | App server (never Seed Protocol) |
| **Arweave DataItem owner** | Same session key (recommended) | App server |

- On-chain policy: Thirdweb session key on the ManagedAccount with `approvedTargets` = **executor module only** (`modularAccountModuleContract`). Not the ManagedAccount itself, not raw EAS (those allow `setEas` / arbitrary attestations).
- Discoverability: revocable EAS sidecar `seedprotocol.publishAuthorization`, attested by the ManagedAccount, recipient = session key.
- **Publish can change canonical heads** (patch / `new_version`). A live grant may supersede prior property attestations. On-chain, the key can only publish through the executor — not revoke, rotate keys or add other signers. (The sidecar's `scopes` string still reads `publish,revoke`; it is part of the permissions hash, so changing it is a coordinated change with existing grants.)

```text
User (owner)
  └── ManagedAccount (attester)
        ├── addSessionKey / removeSessionKey (user)
        ├── Seed executor (multiPublish only; no revoke)
        └── PublishAuthorization sidecar (user-attested)
Automation session key ──UserOp──► module only
Automation session key ──ANS-104──► Arweave
```

## Prerequisites

1. `initPublish` / `PublishProvider` with:
   - `useModularExecutor: true` (typical)
   - **`modularAccountModuleContract`** set to the Seed executor module. To check it at startup, compare it with `readFactorySeedExecutor()` (the executor the configured factory's accounts pin).
2. The executor must be able to act for the ManagedAccount: `isInitialized(account)` is true and `getEAS(account)` matches `easContractAddress`. Enroll installs it:
   - Router ManagedAccounts (the default Thirdweb `ManagedAccountFactory`) with the `SeedExecutorRouterExtension`: `installSeedExecutor()`, sent by the user's in-app EOA (the account admin). The extension rejects it as a self-call, so the smart account can't send it itself.
   - Router accounts without the extension can't run the executor; enroll rejects them with `AUTOMATION_UNSUPPORTED_ACCOUNT` before adding a session key.
3. App generates and stores a session keypair offline; only the **address** is passed into enroll.

## Enroll

```ts
import { initPublish, fromEthersWallet, PublishManager } from '@seedprotocol/publish'
import {
  enrollPublishAutomation,
} from '@seedprotocol/publish/thirdweb'
import { ethers } from 'ethers'

initPublish({
  thirdwebClientId: '...',
  uploadApiBaseUrl: '...',
  useModularExecutor: true,
  modularAccountModuleContract: '0xYourExecutorModule',
})

// Server-generated key (store privately)
const automationWallet = ethers.Wallet.createRandom()

const { authorization } = await enrollPublishAutomation({
  managedAddress: userManagedAccountAddress,
  sessionKeyAddress: automationWallet.address,
  appAddress: optionalAppLabelAddress,
  expiresAt: Math.floor(Date.now() / 1000) + 30 * 24 * 3600, // optional; default 90 days
})

// Persist authorization.uid for later revokePublishAutomation
```

`expiresAt` defaults to 90 days and goes to both the session key and the `PublishAuthorization`. Enrolling the same key again moves its end to the new value, and a key with any target besides the Seed executor has its targets replaced. A publish with a key that isn't approved for the executor alone fails with `MODULAR_SIGNER_ACTIVATION_FAILED` before anything is sent, and an ended key is no longer active.

Accounts with automation keys are meant to be sponsored and hold no ETH. Enroll fails with `AUTOMATION_ACCOUNT_FUNDED`, before sending anything, when the account's balance plus EntryPoint deposit is above `maxAutomationExposureWei` in `initPublish` (default 0.001 ETH). Raise it to enroll an account that holds ETH on purpose, such as one paying its own gas with `payment: { gas: 'user' }`. An automation publish over the limit logs a warning and goes ahead.

Without Thirdweb, import `enrollPublishAutomation` from `@seedprotocol/publish` and pass the wallets the `/thirdweb` version takes from the connected in-app wallet. `userWallet` sends as the ManagedAccount and its signer is an admin EOA; enroll refuses one that sends from any other address before it sends anything. `admin` is that admin EOA sending from itself, and is needed only when the executor isn't installed yet.

```ts
import { createManagedAccountTxSender, enrollPublishAutomation, fromEthersWallet } from '@seedprotocol/publish'

const owner = fromEthersWallet(ownerEthersWallet) // admin EOA of the ManagedAccount
const txSender = await createManagedAccountTxSender({ signer: owner.signer, bundlerUrl, paymasterUrl })
await enrollPublishAutomation({
  managedAddress: txSender.address,
  sessionKeyAddress: automationWallet.address,
  userWallet: { signer: owner.signer, txSender, kind: 'modular' },
  admin: owner,
})
```

Steps performed:

1. Install the executor (`installSeedExecutor` from the admin EOA). The install is confirmed from the receipt's `SeedExecutorInstalled` and `ModuleInitialized` events. If they are missing (the transaction reverted, or a sponsored relayer transaction succeeded without the inner call), enroll throws `EXECUTOR_MODULE_NOT_INSTALLED` with the revert reason when one can be found. When the factory has replaced the executor, each account installs the new one the same way.
2. Check that the module can act for the account. Otherwise throw `ManagedAccountPublishError` with code `AUTOMATION_UNSUPPORTED_ACCOUNT`, before anything is written on-chain. After a fresh install this uses the EAS from the install receipt rather than re-reading, since a load-balanced RPC can serve the read from a node that hasn't seen the install yet.
3. Grant the session key (`setPermissionsForSigner`, signed by `userWallet`'s admin EOA) with module-only `approvedTargets`.
4. Attest `seedprotocol.publishAuthorization` (ManagedAccount attester).

## Server / Node

A browser `thirdwebClientId` is usually locked to app origins. From a server, Thirdweb RPC and the bundler return 401 until `initPublish` includes `thirdwebSecretKey`. Schema reads go through a separate viem client: pass a public `rpcUrl`, or pass `thirdwebClientId` and `thirdwebSecretKey` together so those reads send `x-secret-key`. The secret does not build the RPC URL by itself.

`fromThirdwebAccount(account, { client })` uses a client you already created. Other contract calls still use `getClient()`, which reads `thirdwebSecretKey` / `thirdwebClientId` from `initPublish`.

Node does not start `PublishManager` on import. `await PublishManager.ready()` starts it and resolves when the machine value is `active` (`snapshot.status` is not that signal). `createPublish` returns a promise of the spawned actor (`undefined` if it did not start). That promise settles when the process is spawned. `getPublish` keeps the last finished actor, including a fast failure, until the next publish of that seed.

eas-sdk 2.10’s ESM build named-imports CommonJS `lodash`, which Node rejects. `@seedprotocol/publish` imports eas-sdk, so start the process with `node --import @seedprotocol/sdk/node-eas-lodash`. (`@seedprotocol/sdk` alone doesn’t need the hook from 0.7.4: it loads eas-sdk’s CommonJS build on Node.) The hook loads `lodash-es` (the ESM package) for those eas-sdk imports only.

```ts
initPublish({
  thirdwebClientId: process.env.THIRDWEB_CLIENT_ID,
  thirdwebSecretKey: process.env.THIRDWEB_SECRET_KEY,
  rpcUrl: process.env.RPC_URL,
  uploadApiBaseUrl: process.env.UPLOAD_API_BASE_URL,
  useModularExecutor: true,
  modularAccountModuleContract: '0xYourExecutorModule',
})

await PublishManager.ready()
```

### Creating items in Node

Pass every value to `Item.create`. Text, Number, Boolean, Date, Json, Relation and List values are written as given. Html, Image and File values go through the property's save pipeline before `Item.create` resolves: Html is written to `files/html` and the property's value becomes the storage seed id that publish uploads to Arweave. A value that is already a storage seed id (local id or `0x` uid) is kept as is. Types are matched case-insensitively, so a schema with `"list"` or `"html"` works without mapping.

```ts
const post = await Item.create({
  modelName: 'Post',
  title,
  slug,
  html,                                  // raw HTML string
  authors: authorItems.map((a) => a.seedLocalId),
})
```

`Item.create` rejects if any Html, Image or File value fails to save. The error names the property and the item's `seedLocalId`. The item itself already exists at that point.

To change a value later, assign it and await the save. `ItemProperty.save()` rejects with the save error, or with `ItemPropertySaveValidationError` when the value fails the schema's validation rules.

```ts
const htmlProperty = post.allProperties['html']
htmlProperty.value = updatedHtml
await htmlProperty.save()
```

`post.html = updatedHtml` also starts a save, but returns nothing to await. Use the property when the next step depends on the save.

`createNewItem` is the low-level writer and stores values verbatim. Don't pass it Html, Image or File content. Publish validation rejects such an item with `publish_storage_value_not_saved`.

## Unattended publish / revoke

On-chain publish for automation keys must go through the **ManagedAccount as a UserOp**, with call target = **executor module only** (`modularAccountModuleContract`). `createAttestations` detects an active session key on the ManagedAddress, keeps your provided `PublishWallet`, and routes `multiPublish` to that module.

Automation keys **cannot revoke attestations**. The Seed contracts make revocation owner-only (`execute(EAS, multiRevoke)` from the ManagedAccount), and the executor has no revoke. `revokeAttestations` throws for an automation key before sending anything. `revokePublishAutomation` (removing the key and revoking the sidecar) is signed by the user and is unaffected.

Before each automation publish UserOp, the SDK:

1. Checks that the module can act for the account (`AUTOMATION_UNSUPPORTED_ACCOUNT` if not).
2. Simulates the call from the ManagedAccount with `eth_call`. A call that would revert, or a simulation that can't run, throws `AUTOMATION_PREFLIGHT_FAILED` with the decoded revert reason, and nothing is sent.

```ts
import { PublishManager, fromEthersWallet } from '@seedprotocol/publish'
import type { PublishWallet } from '@seedprotocol/publish'

const automationWallet = /* app-held ethers.Wallet */

// DataItems: same session key can sign ANS-104 via fromEthersWallet (EOA personal_sign).
const dataItemWallet = fromEthersWallet(automationWallet)

// On-chain: pass a PublishWallet whose txSender submits UserOps as this session key
// on the ManagedAccount (e.g. Thirdweb account with session key, or a custom SeedTxSender).
// fromEthersWallet alone sends plain EOA txs and is not sufficient for AA session-key UserOps.
const onChainWallet: PublishWallet = /* session-key UserOp PublishWallet */

await PublishManager.ready()
// dataItemSigner signs the item's files as Arweave data items.
const actor = await PublishManager.createPublish(item, managedAddress, onChainWallet, {
  dataItemSigner: dataItemWallet.signer,
})

// Unpublish is owner-only: it throws for an automation key. Run it with the user's wallet.
```

**Prerequisites for unattended `multiPublish`:**

1. Executor module installed and initialized for the ManagedAccount; session key enrolled with module-only `approvedTargets`
2. The module's `getEAS(account)` already matches publish config (automation keys cannot change it)
3. `PublishWallet.txSender` can submit ManagedAccount UserOps signed by the session key
4. EAS schemas for the models automation publishes are already registered. Automation keys cannot call SchemaRegistry or EAS, so they cannot register or name a missing schema. Any wallet that sends its own transactions can register them ([ADR 0035](adr/0035-any-wallet-registers-schemas.md)); while the user's wallet is connected (the one used for `enrollPublishAutomation`), call `ensureEasSchemasForModels(['Post'], userWallet, { schemaName })`. It reads the loaded model definitions, needs no item, and registers each model's schema, every property's, those of the storage models (Image, File, Html) and the models that relation and list properties reach (`followRefs`, default true), and `string storage_transaction_id`. A call with everything registered only reads, so call it whenever the user's wallet is connected, not only at enrollment: a new schema version can add a property. `{ dryRun: true }` returns the missing definitions without sending. Each missing schema costs two transactions (register, then name it).

   A publish needs a schema only for what it attests: the seed's model and the properties that have a value (or an empty value that removes an earlier attestation). A missing one fails before the UserOp with `EasSchemasNotRegisteredError` (`code: 'EAS_SCHEMAS_NOT_REGISTERED'`), whose `missing` lists every missing definition.

### Tries that don't share a database

A publish's attempt rows ([Interrupted publishes](PUBLISHING.md#interrupted-publishes)) live in its
process's database, and a server job usually creates a new item for each try. A try after a timeout
then can't see that the previous try's UserOp landed, and attests a second Seed. Pass the job's own id
as `nonceKey`: every try sends its UserOp under the EntryPoint nonce key derived from it, so one can
land.

The sender has to pin its nonce. For a thirdweb smart wallet you build yourself, add Seed's nonce hook
beside your paymaster and wrap the account with `pinsNonce`:

```ts
import { fromThirdwebAccount, seedAccountNonce } from '@seedprotocol/publish/thirdweb'

const wallet = smartWallet({
  ...yourOptions,
  overrides: { ...yourOverrides, getAccountNonce: seedAccountNonce },
})
// connect it with the session key as you do now, then:
const onChainWallet = fromThirdwebAccount(account, { client, pinsNonce: true })

await PublishManager.createPublish(item, managedAddress, onChainWallet, {
  dataItemSigner: dataItemWallet.signer,
  nonceKey: `job:${jobId}`,
})
```

`createManagedAccountTxSender` and `createPermissionlessTxSender` pin already.

Before a try, `findPublishByNonceKey({ sender: managedAddress, nonceKey, fromBlock })` says what earlier
tries did, from EntryPoint with no local rows. `sequence` 0 means nothing landed and the publish can go
ahead. Otherwise `userOp` is the landed UserOp: with `success` its transaction holds the Seed, and
without it the try reverted and attested nothing. Save a block from before the first try with the job
to use as `fromBlock`. Logs are read 10,000 blocks per `eth_getLogs` call, and a `fromBlock` more than
`maxBlocks` behind the head (default 1,000,000, 100 calls) throws a `RangeError` before any read. Pass a
larger `bigint`, or `Infinity` for no cap.

Pass `modelName` with the published item's model to get its Seed uid with a successful UserOp:
`userOp.seedUids` lists the new Seeds of that model the sender attested in that UserOp, and
`userOp.seedUid` is set when there is exactly one. Other accounts' UserOps in the same bundle
transaction are left out. A publish that creates other new Seeds of the same model, such as a related
item of that model, gives more than one uid and no `seedUid`.

A publish too large for one transaction goes out in parts
([Publishing](PUBLISHING.md#publish-flow-recommended)), and one `nonceKey` covers them all: part 1
sends under `publishNonceKey(nonceKey)`, the key a publish of one transaction uses, and part *k* under
`publishNonceKey(nonceKey, k)`. `findPublishByNonceKey` reads parts 1, 2, … until a key with
sequence 0 and lists them in `parts`, each with its `sequence` and `userOp`; `sequence` and `userOp`
are part 1's. The item's Seed is in the last part of a finished publish, so read `seedUid` from the
last entry of `parts`. A host that reads EntryPoint by its own key sees only part 1. A try can finish
a publish an earlier try left part-way only from the same Seed database; see
[Resuming a publish on a server](PUBLISHING.md#resuming-a-publish-on-a-server).

A key is spent once a UserOp lands under it, reverted or not. A publish fails with
`PublishNonceKeyError` before anything is uploaded when its key is spent (`NONCE_KEY_SPENT`), its sender
doesn't pin (`NONCE_KEY_NOT_PINNED`), or it would attest directly to EAS (`NONCE_KEY_DIRECT_EAS`). After
a revert, publish again under a new key, such as the job id with a try count.

A thirdweb smart wallet wrapped with `fromThirdwebAccount(account, { pinsNonce: true })` but built
without `overrides.getAccountNonce: seedAccountNonce` passes that check and then sends under a nonce of
its own. The publish then fails with `NONCE_KEY_UNUSED` after the send, with the transaction in
`transactionHash`; its attempt keeps that hash, so a retry settles the transaction from the chain
instead of sending again. Build the wallet with `seedAccountNonce` before using `nonceKey`.

Readers should treat **EAS attester (ManagedAccount)** as authorship. Bind Arweave owners with:

```ts
import { assertStorageBoundToIdentity } from '@seedprotocol/publish/thirdweb'

const { bound, via } = await assertStorageBoundToIdentity({
  managedAddress,
  dataItemOwner: recoveredDataItemOwnerAddress,
})
```

## Disconnect

```ts
import { revokePublishAutomation } from '@seedprotocol/publish/thirdweb'

await revokePublishAutomation({
  managedAddress,
  sessionKeyAddress: automationWallet.address,
  authorizationUid: authorization.uid,
})
```

Removes the session key on-chain, then revokes the sidecar. After revoke, the keypair may still sign Arweave bytes; readers must not treat them as that identity.

## APIs

### `@seedprotocol/eas`

- `PUBLISH_AUTHORIZATION_*`, `decodePublishAuthorizationData`, `assessPublishAuthorization`
- `getPublishAuthorizationFromEas({ identities?, sessionKeys?, apps? })`

### `@seedprotocol/publish`

- `ensurePublishAuthorizationSchema`, `attestPublishAuthorization`, `revokePublishAuthorization`
- `assessPublishAuthorizationLive`
- `assertExecutorModuleReadyForAccount` (check an account before offering enrollment), `simulateCallFromAccount`
- `CreatePublishOptions.nonceKey`, `findPublishByNonceKey`, `publishNonceKey`, `PublishNonceKeyError` (see [Tries that don't share a database](#tries-that-dont-share-a-database))
- `enrollPublishAutomation`, `revokePublishAutomation` (take `userWallet`, and `admin` when the executor needs installing; see [Enroll](#enroll)), `ensureExecutorModuleInstalled(account, getAdmin, config)`
- `ensureAutomationSessionKey`, `removeAutomationSessionKey` (take `admin: PublishWallet`; see below), `isAutomationSessionActive` (`false` when the ManagedAccount has no bytecode; throws if a deployed account’s `isActiveSigner` read fails)

`admin.signer` signs the session-key grant and must be an admin EOA of the ManagedAccount; a signer that isn't fails with `MODULAR_SIGNER_ACTIVATION_FAILED` before anything is sent. `admin.txSender` sends it. The account applies a grant an admin signed whoever sends it, so the admin EOA can send it and pay the gas, or a relayer can. An undeployed account takes the grant only from a sender that is the account, whose first UserOp deploys it.

### `@seedprotocol/publish/thirdweb`

- `approvedTargetsForAutomationPublish`
- `ensureAutomationSessionKey`, `removeAutomationSessionKey` with `admin` optional: it defaults to the connected managed in-app wallet, which signs with its admin EOA and sends a sponsored UserOp from the account
- `enrollPublishAutomation`, `revokePublishAutomation` with `userWallet` defaulting to the connected managed in-app wallet and `admin` to its in-app admin EOA; `ensureExecutorModuleInstalled` with `getAdmin` defaulting to that admin EOA
- `assertStorageBoundToIdentity`
- `seedAccountNonce`, the `getAccountNonce` override that lets `fromThirdwebAccount(account, { pinsNonce: true })` pin
- `buildAutomationSessionKeyPermissions`, `hashAutomationSessionKeyPermissions`

## Integrator checklist

- [ ] Generate per-user (or per-app) session keys; never reuse Seed Protocol keys
- [ ] Call `enrollPublishAutomation` only with the **user’s** ManagedAccount wallet connected, or pass it as `userWallet`
- [ ] Store `authorization.uid` + session key securely; rotate by revoke + re-enroll
- [ ] Enroll again before `expiresAt` (default 90 days); that moves the key's end and attests a new `PublishAuthorization`
- [ ] Keep accounts with automation keys sponsored and free of ETH, and handle `AUTOMATION_ACCOUNT_FUNDED` from enroll
- [ ] Handle `AUTOMATION_UNSUPPORTED_ACCOUNT` from enroll (Router accounts without the executor extension) and `AUTOMATION_PREFLIGHT_FAILED` from publish
- [ ] Revoke attestations with the user's wallet, not the automation key
- [ ] Register content schemas with the user's wallet via `ensureEasSchemasForModels` whenever it is connected (automation keys cannot register schemas)
- [ ] Use a UserOp-capable `PublishWallet` for on-chain txs; `fromEthersWallet` is fine for DataItem signing only
- [ ] Pass a `nonceKey` that every try of a job shares, from a sender that pins its nonce, when tries run in separate processes or create new items
- [ ] Use `assertStorageBoundToIdentity` (or equivalent) before treating Arweave owners as the identity
- [ ] Expose “Disconnect automation” → `revokePublishAutomation`

## Related

- [PUBLISHING.md](./PUBLISHING.md) — publish modes and flows
- [DOMAIN_OWNERSHIP.md](./DOMAIN_OWNERSHIP.md) — sidecar pattern this mirrors
- [ATTESTATION_REVOCATION.md](./ATTESTATION_REVOCATION.md) — unpublish / revoke
