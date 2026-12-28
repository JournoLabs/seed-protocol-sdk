# @seedprotocol/publish

[![npm](https://img.shields.io/npm/v/@seedprotocol/publish.svg)](https://www.npmjs.com/package/@seedprotocol/publish)

Publish UI components and helpers for [Seed Protocol](https://seedprotocol.io): upload item content to Arweave and attest it on EAS from [`@seedprotocol/sdk`](https://www.npmjs.com/package/@seedprotocol/sdk) items, with React providers/hooks and optional Thirdweb wallets.

The publish flow (ConnectButton, etc.) runs `ensureEasSchemasForItem` before `getPublishPayload`, which registers EAS schemas and adds naming attestations so EASSCAN displays them. If you build a custom publish flow that calls `item.getPublishPayload()` directly, you must run schema setup first or use this package's flow.

**`item.publish()` and `item.unpublish()` need this package.** `initPublish()` (or `<PublishProvider config>`) registers the executors behind them: `publishItem` for `item.publish()` and the revocation executor for `item.unpublish()`. Until it runs, both throw. `item.publish(options)` passes `options` through as `CreatePublishOptions`, uses the wallet registered with `useSeedWallet().connect` or `setPublishWallet`, and resolves when the publish has finished (it rejects if it fails). See [docs/ATTESTATION_REVOCATION.md](https://github.com/JournoLabs/seed-protocol-sdk/blob/main/docs/ATTESTATION_REVOCATION.md) for permanence and UX guidance.

**Badges / on-chain vs pending:** use `@seedprotocol/sdk` `getSeedPublishState` for “any on-chain anchor for this seed”, `getPublishPendingDiff` for per-property heads missing attestation UIDs, and `Item.all` (or `useItems` from `@seedprotocol/react`) with `includeEas` (compare `publishedVersionUid` vs `latestVersionUid`) for list rows. When a publish run finishes, observe `usePublishProcess(seedLocalId)` or the `publishProcesses` table instead of ad hoc window events.

## Installation

```bash
npm install @seedprotocol/publish @seedprotocol/sdk @seedprotocol/react react react-dom @tanstack/react-query
# Optional, only for @seedprotocol/publish/thirdweb (ConnectButton, in-app / managed wallets):
npm install thirdweb
```

Peer dependencies: `@seedprotocol/sdk` and `@seedprotocol/react` (the same version as this package; all Seed Protocol packages are released together), `react` / `react-dom` 18 or 19, `@tanstack/react-query` 5, and optionally `thirdweb` 5. The SDK is a peer so your app and this package share one SDK instance (one client, one local database).

## Setup

`uploadApiBaseUrl` is required. Provide either `rpcUrl` or `thirdwebClientId` (RPC falls back to Thirdweb’s edge when only the client id is set).

From Node, a domain-locked client id returns 401. Set `thirdwebSecretKey` (server only) so Thirdweb RPC and the bundler authenticate, and either pass a public `rpcUrl` or pass `thirdwebClientId` together with that secret (`x-secret-key` is attached to viem reads). A secret key alone does not build the viem RPC URL. Call `await PublishManager.ready()` before `createPublish`; that promise is the spawned actor, not the finished publish.

Thirdweb is an **optional** peer. Core publish uses `SeedSigner` + `SeedTxSender` (`PublishWallet`). Import ConnectButton / in-app wallets from `@seedprotocol/publish/thirdweb`. [docs/PUBLISH_WALLETS.md](https://github.com/JournoLabs/seed-protocol-sdk/blob/main/docs/PUBLISH_WALLETS.md) covers wallet adapters, bundlers and paymasters.

### Recipe 1: EIP-1193 + EOA (no Thirdweb)

User pays gas. Works with MetaMask / injected wallets.

```tsx
import {
  PublishProvider,
  useSeedWallet,
  ensureWalletThenPublish,
  initPublish,
} from '@seedprotocol/publish'
import { optimismSepolia } from 'viem/chains'

initPublish({
  uploadApiBaseUrl: import.meta.env.VITE_UPLOAD_API_BASE_URL,
  rpcUrl: import.meta.env.VITE_RPC_URL,
  chain: optimismSepolia,
  accountMode: 'eoa',
})

function Connect() {
  const { status, connect, address } = useSeedWallet()
  return (
    <button
      onClick={() => connect((window as any).ethereum)}
      disabled={status === 'connecting'}
    >
      {address ?? 'Connect wallet'}
    </button>
  )
}

function App() {
  return (
    <PublishProvider>
      <Connect />
    </PublishProvider>
  )
}

// Later, once the wallet is connected:
// await item.publish()   // resolves when uploads and attestations are done
// or, to start without waiting:
// const result = await ensureWalletThenPublish(item)  // signs data items with the wallet
// if (result.outcome === 'started') watch(result.publish)   // the publish actor
// if (result.outcome === 'already_publishing') ...          // this item is publishing already
// if (result.outcome === 'stopped') ...                     // stopPublish came before it started
// if (result.outcome === 'parked_in_other_tab') ...         // it waits for a retry in another tab
// if (result.outcome === 'attempt_open') ...                // an attestation of it may still land
```

With wagmi (and RainbowKit, ConnectKit or Reown AppKit on top of it), pass the connected `WalletClient` through `fromViemWalletClient`. With Privy, pass a wallet from `useWallets()` to `fromPrivyWallet`, which switches it to the publish chain first. Neither adds a dependency: the Privy adapter takes any object with Privy's `address`, `chainId`, `switchChain` and `getEthereumProvider`.

```tsx
import { fromViemWalletClient, fromPrivyWallet, useSeedWallet } from '@seedprotocol/publish'
import { useWalletClient } from 'wagmi'
import { useWallets } from '@privy-io/react-auth'

const { connect } = useSeedWallet()

// wagmi
const { data: walletClient } = useWalletClient()
if (walletClient) await connect(fromViemWalletClient(walletClient))

// Privy (embedded or external wallet)
const { wallets } = useWallets()
await connect(await fromPrivyWallet(wallets[0]))
```

Both send through the wallet, so the user pays gas, and both report `kind: 'eoa'`. For a connector whose account is a smart contract wallet (Coinbase Smart Wallet, Safe), pass `{ kind: 'smart' }` and register a `dataItemSigner`: its signatures can't sign data items, and publish won't attest straight to EAS from it. viem refuses to send from a wallet on another chain (`ChainMismatchError`), so switch a wagmi wallet to the publish chain before publishing.

### Recipe 2: permissionless EIP-7702 (gasless, no Thirdweb)

```tsx
initPublish({
  uploadApiBaseUrl: import.meta.env.VITE_UPLOAD_API_BASE_URL,
  rpcUrl: import.meta.env.VITE_RPC_URL,
  chain: optimismSepolia,
  accountMode: 'eip7702',
  bundlerUrl: import.meta.env.VITE_BUNDLER_URL,
  paymasterUrl: import.meta.env.VITE_PAYMASTER_URL, // optional; defaults to bundlerUrl
})
```

`useSeedWallet().connect(provider)` upgrades the EOA sender to a permissionless EIP-7702 `SeedTxSender` when `accountMode` is `eip7702` and `bundlerUrl` is set. The first UserOp from an EOA carries an EIP-7702 authorization, which the signer's `signAuthorization` signs. Browser wallets don't expose that over EIP-1193, so a plain `connect(provider)` works only for an EOA already delegated to the Simple7702 account; otherwise pass the wallet vendor's call as the `signAuthorization` option of the adapter. `paymasterUrl` is asked with ERC-7677 `pm_getPaymasterStubData` and `pm_getPaymasterData`. Fees come from the bundler's `pimlico_getUserOperationGasPrice` when it answers that method, and from the chain's estimate otherwise.

To send as a Seed ManagedAccount without Thirdweb, build its sender with `createManagedAccountTxSender`. It sends UserOps through any EntryPoint v0.6 bundler, sponsored by an ERC-7677 paymaster unless `sponsored: false`, and raises the bundler's `callGasLimit` estimate by `CALL_GAS_HEADROOM_BPS` (1.2x) before the paymaster signs. Without `managedAddress` it uses the account the signer administers through the factory, and its first UserOp deploys it. A session key the account granted can sign too; pass `managedAddress` then.

```ts
const txSender = await createManagedAccountTxSender({
  signer: owner.signer, // admin EOA or session key
  bundlerUrl: import.meta.env.VITE_BUNDLER_URL,
  paymasterUrl: import.meta.env.VITE_PAYMASTER_URL,
})
await ensureAutomationSessionKey({ managedAddress: txSender.address, sessionKeyAddress, expiresAt, admin: { signer: owner.signer, txSender } })
```

Register `{ signer: owner.signer, txSender, kind: 'modular', publisherAddress: txSender.address }` with `setPublishWallet` to publish as the account. With `useModularExecutor`, publish sends `multiPublish` from a wallet whose `txSender.address` is the publishing address and whose `kind` isn't `'eoa'`, without connecting a Thirdweb in-app wallet. Any other wallet still goes through the Thirdweb prep.

### Recipe 3: Thirdweb ConnectButton (batteries-included)

```tsx
import { initPublish } from '@seedprotocol/publish'
import {
  PublishProvider,
  ConnectButton,
} from '@seedprotocol/publish/thirdweb'

initPublish({
  thirdwebClientId: import.meta.env.VITE_THIRDWEB_CLIENT_ID,
  uploadApiBaseUrl: import.meta.env.VITE_UPLOAD_API_BASE_URL,
})

function App() {
  return (
    <PublishProvider
      config={{
        thirdwebClientId: import.meta.env.VITE_THIRDWEB_CLIENT_ID,
        uploadApiBaseUrl: import.meta.env.VITE_UPLOAD_API_BASE_URL,
      }}
    >
      <ConnectButton />
    </PublishProvider>
  )
}
```

`config` is the publish config. `PublishProvider` renders a `SeedProvider`, and passes it `seedConfig` (as its `config`), `addresses` and `onInitError`: with `seedConfig` set, the provider initializes the Seed client, so the app needs no `SeedProvider` of its own.

You can optionally pass `queryClient` or `queryClientRef` to customize the Seed QueryClient.

The in-app wallet session lives in localStorage under `seedProtocol:inAppPublish:`, mirrored to thirdweb's `walletToken-<clientId>` key. `clearInAppPublishSession()` from `@seedprotocol/publish/thirdweb` removes those keys and the Disconnect flag `disconnectPublishWallet()` sets, and clears the registered publish wallet, so the user signs in again. Call it beside the SDK's `client.resetLocalData()` when "start fresh" should also sign the user out. It leaves thirdweb's other keys and a wallet already connected in thirdweb's React state; disconnect that wallet as well.

### Who pays

A publish costs EVM gas (attestations, schema registration) and Arweave storage. Who pays follows
from the sender your config selects:

| Sender | Selected by | Gas |
|---|---|---|
| Thirdweb managed account | `useModularExecutor: true` | sponsored by Thirdweb unless `thirdweb.sponsorGas: false` |
| Permissionless EIP-7702 | `bundlerUrl` (Recipe 2) | sponsored by `paymasterUrl`, else the bundler |
| Connected wallet | neither | the user's ETH |

Files go to Arweave as data items signed by the user's key. By default they go to the upload API's
bundler routes at `uploadApiBaseUrl`, and its operator pays for them.

To state the intent instead, set `payment`. It fills in those settings' defaults, and `initPublish`
throws `PublishPaymentConfigError` when a setting contradicts it:

```typescript
initPublish({
  // ...
  bundlerUrl: import.meta.env.VITE_BUNDLER_URL,
  payment: { gas: 'user', storage: 'operator' }, // EIP-7702 sender without a paymaster
})
```

`resolvePublishPayment(getPublishConfig())` returns the resolved sender and payers; `estimatePublishCost`
reports the same in `evm.userPays` / `arweave.userPays` (`arweave` is absent when the blob store
doesn't use the upload API).

#### Users pay for storage (Turbo)

`payment: { storage: 'user' }` sends the data items (signed by the user's EVM key)
straight to [Turbo](https://docs.ar.io/build/upload/bundling-services/), which charges that address's
Turbo credits. Users top up through Turbo with a card or crypto. Items under Turbo's free-tier size
cost nothing. Before uploading, the publish checks the balance covers the items and fails with
`InsufficientStorageCreditsError` (with `address`, `requiredWinc`, `balanceWinc`) if not, so nothing
is half-uploaded.

```typescript
initPublish({
  // ...
  payment: {
    storage: 'user',
    // Optional: other Turbo endpoints, or app wallets whose shared credits pay first (x-paid-by)
    userStorage: { provider: 'turbo', paidBy: ['0xYourAppWallet'] },
  },
})
```

`getTurboBalanceWinc(endpoints, address)` and `getTurboPriceWinc(endpoints, bytes)` help show a
balance or price before publishing.

#### Approving and billing publishes

`authorizePublish` runs before a publish spends anything (before schema registration, uploads and
attestations). Use it to confirm the cost with the user, check a quota, or charge them. Return
`false` or throw to refuse (the publish fails with `PublishNotAuthorizedError`); return `true` or
nothing to go ahead; return `{ token }` to also send the token to the upload API as the
`X-Seed-Publish-Authorization` header on that publish's requests, so the operator can meter or
bill against it.

```typescript
initPublish({
  // ...
  authorizePublish: async ({ item, payment, getEstimate }) => {
    const estimate = await getEstimate() // fetches prices; skip it if you don't need it
    const { approved, receiptId } = await myBilling.charge(item.seedLocalId, estimate.totalUsd)
    return approved ? { token: receiptId } : false
  },
})
```

It can also be passed per publish (`CreatePublishOptions.authorizePublish`). A publish resumed
after a reload is not asked again once it got past this step; one restored before approval asks
the config hook. The token is not sent to Turbo.

### Choosing a chain

Publishing works on any EVM chain with [EAS](https://github.com/ethereum-attestation-service/eas-contracts#deployments) deployed. Pass a viem `chain`; it defaults to Optimism Sepolia. The same chain drives viem reads, transaction routing and the Thirdweb wallet / ConnectButton. When `rpcUrl` is set, Thirdweb uses it too, so Seed's checks and Thirdweb's calls always reach the same node.

```ts
import { base } from 'viem/chains'

initPublish({
  uploadApiBaseUrl: import.meta.env.VITE_UPLOAD_API_BASE_URL,
  rpcUrl: import.meta.env.VITE_RPC_URL,
  chain: base,
})
```

- **Known chains** (`EAS_CHAIN_DEPLOYMENTS`: Ethereum, Sepolia, Optimism, Optimism Sepolia, Base, Base Sepolia, Arbitrum One / Sepolia, Polygon, Scroll, Linea) resolve the EAS and SchemaRegistry addresses automatically.
- **Other chains** need `easContractAddress` and `schemaRegistryAddress`; `initPublish` throws without them. These options also override the built-in addresses on known chains.
- **Managed / modular account flows** (Thirdweb ManagedAccount, `useModularExecutor`) need a ManagedAccount factory on the chain. One is built in for Optimism Sepolia only (`MANAGED_ACCOUNT_FACTORY_ADDRESSES`); elsewhere pass `managedAccountFactoryAddress` and an executor module you have deployed. The EOA / direct EAS path needs neither.
- `ensureEasSchemasForItem` registers the missing model and property schemas a publish attests under. `ensureEasSchemasForModels(modelNames, wallet)` registers everything a model can attest under, with no item, so an automation key (which can't register) finds them. The base schemas (Version and EAS's "Name a Schema") are registered by the protocol for each supported chain (seed-protocol `seed:ensure-schemas`); if one is missing, publishing fails before sending anything.
- SDK reads (EAS sync, schema lookups) follow the publish chain's easscan indexer automatically. For a chain without a known indexer, or a self-hosted one, set `SeedConfig.eas.indexerUrl`. If the SDK sets `eas.chainId`, it must match `chain.id` or init throws. The `EAS_ENDPOINT` / `NEXT_PUBLIC_EAS_ENDPOINT` env vars still override the chain's default indexer, but one set to another chain's known easscan indexer throws (`SeedConfig.eas.indexerUrl` takes precedence over both).
- The SDK's local database remembers which chain its attestations came from. Pointing an existing database at a different chain fails at init, sync or publish with a chain-mismatch error rather than mixing data from two chains. Use a separate `filesDir` / database per chain. Databases created before this check are treated as Optimism Sepolia.
- Before the first publish or revoke, `verifyPublishChain()` checks that the RPC reports `chain.id` and that EAS, the SchemaRegistry and any configured factory / executor module have code on the chain. It throws `PublishChainConfigError` listing every problem. Call it at startup to fail earlier.
- While `@seedprotocol/publish` is loaded but `initPublish` hasn't run, SDK EAS sync waits (up to 30s) for the publish chain instead of syncing the default chain. Set `SeedConfig.eas.chainId` to skip the wait.

The resolved values are on `getPublishConfig()` (`chain`, `easContractAddress`, `schemaRegistryAddress`, `thirdwebAccountFactoryAddress`, `easChain`).

### Local OP Sepolia twin

The protocol's twin (`seed-protocol`: `bun run twin:up`) is an OP Sepolia fork on chain **31337** with a local bundler (no paymaster) and EAS indexer. Thirdweb's hosted paymaster and EIP-7702 service can't reach it, so the wallets need the `thirdweb` settings below. `seedTwinConfig` reads the endpoints and addresses from `seed-protocol/.twin/twin.json`, which change with each deploy; it ignores the file's test-account keys.

```ts
import { initPublish, seedTwinConfig } from '@seedprotocol/publish'
import twinJson from '../seed-protocol/.twin/twin.json'

const twin = seedTwinConfig(twinJson)

initPublish({
  ...twin.publish, // chain 31337, rpcUrl, addresses, executor, thirdweb: { bundlerUrl, sponsorGas: false, modularWalletMode: 'EOA' }
  uploadApiBaseUrl: 'http://localhost:3000', // your local upload API
  thirdwebClientId, // login stays hosted; allow the local origin
  useModularExecutor: true,
})

// SDK
client.init({ config: { ...config, eas: twin.eas, filesDir: `.seed-${twin.chain.id}` } })
```

Configuring the twin by hand instead: the twin's bundler goes in `thirdweb.bundlerUrl`, not the top-level `bundlerUrl`. That one feeds the permissionless EIP-7702 sender, needs an EntryPoint v0.8 bundler (the twin's is v0.6) and is rejected when the bundler reports no v0.8 support. On a local chain (31337 / 1337, or a loopback RPC), the Thirdweb wallets throw for `modularWalletMode: 'EIP7702'` and for a missing `thirdweb.bundlerUrl`, since Thirdweb's hosted services can't reach it.

Fund both the ManagedAccount and the in-app EOA before publishing: `bun run twin:fund <managedAddress> <eoaAddress>` in `seed-protocol`. Each `twin:up` resets the chain, so clear the local Seed DB (`filesDir`) and browser storage too.

Twin quirks the SDK handles: automation pre-flight simulations retry with a balance override when the account can't cover OP's up-front L1 fee, EOA sends retry when the fork's pending-nonce lookup lags a block, and `getArweave()` follows the gateway's protocol and port (e.g. `http://localhost:1984`).

### Arweave uploads

Publish signs each file (image, Html, ...) as an Arweave data item and posts them in one batch to `${uploadApiBaseUrl}/api/upload/arweave/batch`, whose operator pays for them (or to Turbo with `payment: { storage: 'user' }`). A background worker records each bundle's L1 transaction once it is anchored.

**Size limits:** a publish whose uploads add up to more than `maxUploadBytes` (default 100 MiB) fails with `UploadTooLargeError` before reading any file. Over `confirmUploadAboveBytes` (default 25 MiB) it fails with `UploadNeedsConfirmError` until it is given `confirmUpload: true`. Both errors carry an `estimate` with the size, upload time and memory, and `estimatePublishCost` returns the same in `upload`. A browser publish holds about 7 copies of its upload bytes in memory. See [docs/PUBLISH_MEMORY.md](https://github.com/JournoLabs/seed-protocol-sdk/blob/main/docs/PUBLISH_MEMORY.md) for the measurements and an example confirm. A publish through the publish contract that won't fit in one transaction goes out in several, in the same publish: no transaction is over 120,000 bytes of calldata or over `maxPublishGas` (default 16,000,000) and the block gas limit, by the gas estimate with 30% headroom. One item, or one cycle of references, too large for a transaction on its own fails with `ManagedAccountPublishError` code `PUBLISH_TOO_LARGE` before anything is uploaded. `checking` sizes the payload with a placeholder for each upload's Arweave id and sets `expectedPublishTransactions` in the publish's context. See [docs/PUBLISHING.md](https://github.com/JournoLabs/seed-protocol-sdk/blob/main/docs/PUBLISHING.md#publish-flow-recommended).

Provide a data item signer at publish time via `PublishManager.createPublish` options:

```tsx
// Signer passed at publish time (recommended for apps where signer isn't available at startup)
PublishManager.createPublish(item, address, account, {
  signDataItems: async (uploads) => {
    // Publish uploads nothing itself here: it attests the ids you return, in the order of `uploads`.
    const results = []
    for (const u of uploads) {
      // Your code: sign `u.blob` with `u.tags` as a data item (ArConnect, MetaMask, etc.) and upload it.
      const id = await signAndUpload(u.blob, u.tags)
      results.push({ transaction: { id }, versionId: u.versionLocalId, modelName: u.itemPropertyName })
    }
    return results
  },
})

// Or for backend/scripts with a private key:
PublishManager.createPublish(item, address, account, {
  dataItemSigner: myArweaveSigner,
})
```

You can also provide `signDataItems` or `dataItemSigner` in the PublishProvider config as a fallback when the signer is available at startup.

**Html properties with embedded `data:image/...;base64,...` (materialization):** the publish machine runs a two-phase flow: phase 1 uploads non-deferred payloads (including materialized Image DataItems), rewrites Html files on disk with Arweave URLs, then phase 2 builds and uploads Html-only DataItems. **`signDataItems` is invoked twice per publish** in that scenario (once per phase)—implementations must sign and upload the `uploads` array they receive each time. The in-process **`dataItemSigner`** path performs two HTTP batch uploads to your bundler API. Per-property `htmlEmbeddedDataUriPolicy: 'preserve'` skips materialization and keeps a single phase, unless the Html has `seed:property/<name>` placeholders (see [docs/PUBLISHING.md](https://github.com/JournoLabs/seed-protocol-sdk/blob/main/docs/PUBLISHING.md)), which always take the two-phase path.

### Arweave upload tags

Add optional tags (e.g. `App-Name`) on **`PublishProvider` / `initPublish` config** as **`arweaveUploadTags`**, and/or per publish via **`createPublish` options**. Resolved order: **`[...configTags, ...perPublishTags]`**, appended after `Content-SHA-256` / `Content-Type` on each upload.

When implementing **`signDataItems`**, use **`upload.tags`** as the tag list for each DataItem. Avoid rebuilding tags from `contentHash` / `contentType` only, or you will drop configured tags.

### Publish process history

Local publish runs are stored in SQLite (`publish_processes`). Useful exports from `@seedprotocol/publish`:

| Need | API |
|------|-----|
| All runs, newest first (global activity) | `usePublishProcesses()`, or `usePublishProcessesState()` if you also need a non-`in_progress` count in one subscription |
| Runs for one seed only | `usePublishProcessesForSeed(seedLocalId)`, or `usePublishProcessesStateForSeed(seedLocalId)` |
| Non-active count only | `usePublishProcessesNonActiveCount()` or `usePublishProcessesNonActiveCountForSeed(seedLocalId)` |
| Clear finished runs (keep `in_progress`) app-wide | `clearCompletedPublishProcesses()` |
| Clear finished runs for one seed only | `clearCompletedPublishProcessesForSeed(seedLocalId)` |
| Remove one run by row id | `deletePublishProcessById(id)` |
| Remove many runs by row ids | `deletePublishProcessesByIds(ids)` |
| Which tab runs an `in_progress` run: this one, another, or none | `publishLockHolder(seedLocalId)` resolves `'here'`, `'other-tab'` or `'none'` ([Multiple tabs](https://github.com/JournoLabs/seed-protocol-sdk/blob/main/docs/MULTI_TAB.md)) |
| Wipe **all** history for a seed (including in-progress) | `deletePublishProcessesForSeed(seedLocalId)` — deletes every row for that seed, not a single run |

```ts
import {
  usePublishProcessesStateForSeed,
  clearCompletedPublishProcessesForSeed,
  deletePublishProcessById,
} from '@seedprotocol/publish'

// Per-seed history + “clear finished for this seed” without scanning the full table
const { records } = usePublishProcessesStateForSeed(item.seedLocalId)
await clearCompletedPublishProcessesForSeed(item.seedLocalId)
await deletePublishProcessById(runId) // numeric row id from `records`
```

### Publish automation (ManagedAccount grants)

Apps can enroll a server-held session key to publish/revoke on a user’s ManagedAccount without taking the user’s root key. Requires `modularAccountModuleContract` (executor-module-only `approvedTargets`). See [docs/PUBLISH_AUTOMATION.md](https://github.com/JournoLabs/seed-protocol-sdk/blob/main/docs/PUBLISH_AUTOMATION.md).

APIs live on `@seedprotocol/publish` (sidecar attest/revoke, and `enrollPublishAutomation`, `revokePublishAutomation` and the session-key helpers taking wallets) and `@seedprotocol/publish/thirdweb` (the same with wallets defaulting to the connected in-app wallet, and `assertStorageBoundToIdentity`).

### Modular executor (`useModularExecutor`)

With **`useModularExecutor`**, two Thirdweb in-app wallets share one login:

- **Managed wallet** (`getManagedAccountWallet`, EIP-4337): the user's **ManagedAccount** smart account, created by the ManagedAccount factory with the user's in-app EOA as admin. It is the attester, and it publishes.
- **Modular wallet** (`getModularAccountWallet`): that same in-app EOA. It signs DataItems and sends the few **admin-only** transactions, such as `installSeedExecutor`. `thirdweb.modularWalletMode` picks EIP-7702 through Thirdweb (default; gas-sponsored unless `thirdweb.sponsorGas` is `false`) or a plain funded EOA (`'EOA'`); the address is the same either way.

Both wallets offer the sign-in options in `thirdweb.authOptions` (thirdweb's `InAppWalletAuth[]`), in the order the connect modal shows them; the default is `['farcaster', 'email', 'passkey', 'phone']`. An in-app wallet belongs to the login that created it, so removing an option locks out returning users who signed in with it and never linked another login.

**Publishing.** `createAttestations` sends interactive `multiPublish` as a **UserOp from the managed smart account**, calling the account itself (`execute(account, multiPublish)`). The Seed extension accepts that self-call; direct calls from session keys or other non-admins revert with `Unauthorized`. Before the first publish, `ensureModularPublishBootstrap`:

1. Connects the managed wallet and checks it is the publishing account.
2. Checks the account's `getEas()` against `easContractAddress`. Current Seed extensions fix EAS at deployment, so a mismatch is a config error. Only pre-rollout accounts that report no EAS get `setEas`, sent by the admin EOA.

**Executor.** `runModularExecutorPublishPrep()` ensures the ManagedAccount is deployed and, when `modularAccountModuleContract` is set, tries to install the Seed executor: `installSeedExecutor()` from the admin EOA on Router accounts with the `SeedExecutorRouterExtension`; other accounts are skipped. Interactive publishing doesn't use the executor, so a failed install (for example, `modularAccountModuleContract` naming a different executor than the one the account's extension pins) only logs a warning. `enrollPublishAutomation` requires the install and fails with `EXECUTOR_MODULE_NOT_INSTALLED`. To catch a stale `modularAccountModuleContract` at startup, compare it with `readFactorySeedExecutor()`.

**Session keys** may only target the executor (`approvedTargetsForAutomationPublish`), never the account (which would allow any self-call) or EAS. Interactive publishing needs no session key. `ensureAutomationSessionKey` and `removeAutomationSessionKey` take an `admin` `PublishWallet`: its signer, an admin EOA of the account, signs the grant, and its sender sends it. The account accepts the grant from any sender, so the admin EOA can send it and pay the gas itself. The `/thirdweb` versions default `admin` to the connected managed in-app wallet.

**Automation** session keys publish through the executor only (see [PUBLISH_AUTOMATION.md](https://github.com/JournoLabs/seed-protocol-sdk/blob/main/docs/PUBLISH_AUTOMATION.md)) and cannot revoke. **Revocation** is owner-only: `revokeAttestations` sends `multiRevoke` to EAS from the publishing account.

**Routing:** `multiPublish` calldata uses the ABI generated from the reference deployment `MULTI_PUBLISH_ABI_REFERENCE_ADDRESS_OP_SEPOLIA` (`0xcd8c…`). The transaction `to` is the managed account for interactive publish, or the executor module for automation keys. Non-modular publish targets the deployed publisher contract. **EOAs** (no contract at `address`) never use `multiPublish`; they attest on EAS directly (`createAttestationsDirectToEas`). Set **`useDirectEas: true`** to force that path.

**`ensureSmartWalletThenPublish`:** with `useModularExecutor`, the account from `getConnectedAccount()` publishes and the `activeAccount` argument is ignored. On both paths data items are signed by the caller's `dataItemSigner`, else the config's, else the registered session's, else the wallet's EOA.

**Resolved config:** use **`getPublishConfig()`** after `initPublish` / `PublishProvider` for resolved defaults, not only `usePublishConfig()`, which returns the raw `PublishConfig`.

## Development

From a checkout of the monorepo:

```bash
bun install
bun run build
```

## License

MIT
