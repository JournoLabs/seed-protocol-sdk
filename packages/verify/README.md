# @seedprotocol/verify

Checks a Seed Protocol record against EAS and Arweave without the SDK. It depends only on
`@seedprotocol/eas/lite`, `@noble/hashes` and `@noble/curves`.

The package is not on npm yet. It exports:

- `verifySeed(record, options)`: checks a record read with `@seedprotocol/query`.
- `verifyReceipt(receipt, options)`: checks the claims a page embeds, described in
  [SPEC.md](SPEC.md).
- `readReceipt(document | json)` and `parseReceipt(value)`: read receipts.
- `seedVerificationState(result)`: the state to show for a result, with its reasons.

## Check a record

```ts
import { getSeed } from '@seedprotocol/query'
import { seedVerificationState, verifySeed } from '@seedprotocol/verify'

const asOf = Math.floor(Date.now() / 1000) // when the record is read
const record = await getSeed(seedUid)
if (record) {
  const result = await verifySeed(record, { asOf, models, rpcUrl: 'https://sepolia.optimism.io' })
  const { state, reasons } = seedVerificationState(result)
  const label = result.attester && `attested by ${result.attester}`
}
```

`models` is your schema file's `models`, the object you give query's `setQueryModels`.

| Option | Meaning |
| --- | --- |
| `asOf` | Unix seconds: when the record was read. `values` is exact only with it. Without it the record is checked against the latest state, and a value equal to an earlier attestation passes `values` and fails `currency`. |
| `models` | Matches List relations under the keys query gives them with your models. Without it, a list key that comes from the models (`coAuthors`) is `not_checked` when it holds uids, and stays `unattested` when it holds expanded objects. |
| `bodies` | By record key, the body you show for a stored field, before sanitizing, as a string or bytes. It replaces the record's value. |
| `gateways` | Arweave gateways to read from, and the hosts trusted in links. Default: `https://arweave.net`, `https://zigza.xyz` and `https://ar.seedprotocol.io`. Passing it replaces all three. |
| `linkBases` | The base URLs your app re-hosted Arweave links onto, besides `gateways`. An Arweave link moved to any other host counts as a change and fails. |
| `rpcUrl` | Confirms revocation and attestation data on chain. |
| `chainId`, `easEndpoint` | The EAS chain, OP Sepolia by default, or an indexer's GraphQL URL. |
| `fetch`, `signal` | The `fetch` to use, and a signal to abort requests. |

## Check a page's receipt

A receipt is a set of claims a page embeds beside the content, described in [SPEC.md](SPEC.md). It
holds no values, so a passing result covers the fields it names; the others are listed under
`values` as `omitted`. [Verification receipts](../../docs/VERIFICATION.md) covers making and
embedding one.

```ts
import { readReceipt, verifyReceipt } from '@seedprotocol/verify'

for (const receipt of readReceipt(document)) {
  const result = await verifyReceipt(receipt, { rpcUrl: 'https://sepolia.optimism.io' })
}
```

`readReceipt` also takes one receipt as a JSON string, and throws `ReceiptError` when a block isn't
a receipt. `verifyReceipt` reads the chain named in the receipt.

A badge drawn by the page that embeds the receipt tells a reader nothing the page couldn't fake.
A reader's check runs in code the page doesn't control.

## Checks

Each check is `{ status, detail, items? }`, with `status` `passed`, `failed` or `not_checked`.
`items` reports each field or attestation.

| Check | `passed` means | `failed` means |
| --- | --- | --- |
| `attestations` | The Seed, its Version and their properties recompute to their uids and refer to each other, by the Seed's attester. | A row doesn't match its uid, a reference doesn't hold, or the chain differs from the indexer. |
| `values` | Each value compared is the one attested at `asOf`. | A value differs from its attestation. |
| `storage` | Each stored body is the one its Arweave transaction id commits to. | What is shown isn't that content, or a receipt's claim about it doesn't hold. |
| `currency` | The indexer reports nothing newer. | The content is outdated: there is a newer Version, property or stored body. |
| `revocation` | The chain, read over `rpcUrl`, reports nothing behind what is shown as revoked. Without `rpcUrl` it is `not_checked`. | The Seed, the Version or a shown attestation is revoked. |

A request to EAS, an RPC or a gateway that fails gives `not_checked`, never `failed`. Items under
`values` can also be `unattested` (a key in the record with no attestation) or `omitted` (attested,
not in the record); neither fails the check. Related objects are checked as seeds of their own, under
`related`, under every key that holds them. A related object that names no values has `values`
`passed` with the detail "the Version was checked"; one that refers back to a seed above it is
`not_checked`. Only attestations by the Seed's attester count.

For an encrypted body, `storage` checks the stored envelope and the body's `values` item is
`not_checked`: nothing is decrypted.

## State

`verifySeed` and `verifyReceipt` return a `SeedVerification`, one result per check, with no overall
verdict. `seedVerificationState` reads a result and its related seeds and returns the first of:

| State | When |
| --- | --- |
| `altered` | `values`, `storage` or `attestations` failed |
| `withdrawn` | `revocation` failed |
| `outdated` | `currency` failed |
| `unverifiable` | `values`, `storage` or `attestations` wasn't checked |
| `verified` | none of the above |

A `currency` or `revocation` check that didn't run leaves the state as it is, and the reasons name
it. An encrypted body that wasn't compared doesn't make a result `unverifiable`; the reasons then
include `encrypted content`.

## Attester

Name the author by the attester address: "attested by 0x…". Don't name the signer of the Arweave
data item, which can be a different key.

## Limits

- Without `rpcUrl` the indexer is trusted that the attestations exist and are live. A recomputed uid
  shows only that a row's fields are consistent with each other.
- The latest Version and revocations are as the indexer reports them. An indexer can leave out a
  newer Version or a revocation. `rpcUrl` confirms revocation and data for the uids shown, not that
  no newer Version exists.
- Which attestation was current at `asOf` is decided by the indexer's `timeCreated`, which isn't
  part of the uid and isn't read from the chain.
- With `rpcUrl`, an RPC that fails or serves another chain leaves `revocation` `not_checked`, and
  the `attestations` detail says which rows were not confirmed on chain. A node that hasn't seen an
  attestation made in the last 15 minutes leaves both checks `not_checked`. An older attestation
  the contract doesn't have fails `attestations`.
- The attester is an address. Who holds it is not checked.
