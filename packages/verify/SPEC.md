# Seed receipt, version 1

A receipt is a set of claims a page embeds beside content from Seed: which Seed and Version it
shows, which EAS attestations hold the values, and which Arweave data items hold the bodies. It
carries no values. A verifier reads them from the chain and checks each claim, so a receipt that
says something untrue fails or comes back outdated.

`verifyReceipt` in `@seedprotocol/verify` implements this document.

## Embedding

```html
<script type="application/seed-receipt+json">{ "v": 1, ... }</script>
```

A page may hold several blocks, one per Seed shown. Each block is one JSON object. `readReceipt`
reads every block of a document, in order, and rejects the document if one isn't a receipt.

## Shape

```json
{
  "v": 1,
  "chainId": 11155420,
  "seedUid": "0x…",
  "versionUid": "0x…",
  "asOf": 1766800000,
  "properties": [{ "key": "title", "easName": "title", "uid": "0x…" }],
  "storage": [
    { "key": "html", "uid": "0x…", "storageSeedUid": "0x…", "txId": "BYJrg22J…", "sha256": "…" }
  ],
  "related": [{ "key": "author", "seedUid": "0x…", "versionUid": "0x…", "asOf": 1766800000 }]
}
```

Every field is required; an empty array stands for none. Readers ignore other fields.

| Field | Encoding |
|---|---|
| `v` | The number `1`. |
| `chainId` | The EAS chain, a positive integer. |
| `seedUid`, `versionUid`, `uid`, `storageSeedUid` | `0x` and 64 lowercase hex digits. |
| `asOf` | Unix seconds, a non-negative integer: when the content shown was read. |
| `key` | The name the page's record holds the value under, a non-empty string. A list entry may end in `[n]`. |
| `easName` | The field name in the attestation's schema, a non-empty string. |
| `txId` | The Arweave data item id, 43 base64url characters. |
| `sha256` | SHA-256 of the data item's body, 64 lowercase hex digits. |

`properties[].uid` is a property attestation on the Version. `storage[].uid` is the
`storage_transaction_id` attestation on the storage seed's Version, and `storageSeedUid` is that
storage seed, which is the Seed itself when the Seed is an Html, Image or File.

## Checks

The result has five checks, each `passed`, `failed` or `not_checked`: `attestations`, `values`,
`storage`, `currency` and `revocation`. A request to EAS, an RPC or a gateway that fails, and an
attestation or Version the indexer doesn't have, give `not_checked`, never `failed`.

The chain is the receipt's `chainId`, even when the caller names another. With no known EAS
deployment for it and no endpoint given by the caller, every check is `not_checked`.

"Current at `t`" means, among a Version's attestations of one schema made by `t`, the newest that
was not revoked by `t`, else the newest. The Version of a seed at `t` is chosen the same way among
its Versions.

Only attestations by the Seed's attester count.

1. **Seed and Version.** The Seed is a Seed attestation and the Version refers to it. Each
   attestation used must recompute to its uid from its own fields, or `attestations` fails. A
   Version made after `asOf`, or superseded by another Version by `asOf`, fails `values` under the
   key `versionUid`.
2. **Properties.** For each entry, `uid` is a property attestation on the Version whose schema
   names `easName`, that name is one a record holds under `key`, and the attestation was current
   at `asOf` and not revoked by then. Otherwise `values` fails for `key`. A uid from another
   attester, or one that refers to something else, also fails `attestations`. A uid superseded
   after `asOf` passes `values` and fails `currency`.
3. **Storage.** For each entry, the Version's current attestation under `key` names
   `storageSeedUid`; `uid` is the `storage_transaction_id` current at `asOf` on that storage
   seed's Version at `asOf`, by the Seed's attester; and it holds `txId`. The body is read from a
   gateway, checked against `txId` (the data item's signature and deep hash), and its SHA-256
   compared with `sha256`. A claim that doesn't hold fails `storage`. A body no gateway serves, and
   an id that can't be recovered from a legacy `bytes32` value, are `not_checked`. `sha256` alone
   proves nothing: it is compared only with bytes that passed the signature check.
4. **Related seeds.** For each entry, the Version's current attestation under `key` names
   `seedUid`, or `values` fails. The entry is then checked as a seed of its own at its
   `versionUid` and `asOf`, with no values named, and reported under `related`. A related seed
   that is outdated makes `currency` fail.
5. **Content with no storage entry.** A value claimed in `properties` that names a storage seed,
   and the content of a Seed that is itself Html, an image or a file, has its storage checked
   even when `storage` leaves it out.
6. **Omitted fields.** Attested fields of the Version at `asOf` that the receipt doesn't name are
   listed under `values` as `omitted`. They don't fail anything: `passed` covers only the fields
   named. `values` is `not_checked` when the receipt names none.
7. **Currency.** `failed` means outdated: a newer Version exists, a property was attested on the
   Version after `asOf`, or a claimed value or stored body has since changed.
8. **Revocation.** `failed` when the Seed, the Version or a claimed attestation is revoked now. With
   an RPC endpoint each is also read from the EAS contract.

A List relation is attested as `<singular key>_<model>_ids`, so `easName`
`co_author_identity_ids` is accepted under `coAuthors`, `co_authors` or the first word made plural
(`cos`).

## Result keys

Items are keyed by the receipt's `key`. A related seed named by a list is reported under
`key[n]`, `n` its position in the attested list.

## Test vectors

Each file in `__tests__/vectors/` (in the repository, not the npm package) is
`{ receipt, eas, gateway, expected }`:

- `eas`: attestations as the indexer gives them, with `schemaDefinition`, `schemaResolver` and
  `schemaRevocable` beside the attestation's fields.
- `gateway`: data items as `{ txId, header, bodyBase64 }`. `header` holds `signatureType`,
  `signature`, `owner`, `target`, `anchor` (base64url) and `tags`; `bodyBase64` is standard base64.
- `expected`: the result of the checks without `detail` strings.

| File | Case |
|---|---|
| `passed.json` | Every claim holds. |
| `superseded-before-as-of.json` | The title was replaced before `asOf`: `values` fails. |
| `superseded-after-as-of.json` | The title was replaced after `asOf`: `currency` fails. |
| `eas-name-mismatch.json` | `easName` isn't the attestation's field name: `values` fails. |
| `foreign-attester.json` | A claimed uid is from another attester: `attestations` and `values` fail. |
| `body-hash-mismatch.json` | `sha256` isn't the stored body's: `storage` fails. |
| `unknown-chain.json` | No EAS deployment is known for `chainId`: every check is `not_checked`. |
