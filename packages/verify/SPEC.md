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

## Writing a receipt

`seedReceiptJson` and `seedReceiptScript` in `@seedprotocol/eas/lite` write the format this way.

A writer lowercases every uid and `sha256` and writes the fields in the order under Shape. A reader
accepts any order and ignores other fields.

JSON that goes inside a `<script>` element holds no `<`, `>`, `&`, U+2028 or U+2029. A writer
writes them as `\u003c`, `\u003e`, `\u0026`, `\u2028` and `\u2029`, which occur only inside
strings and parse back to the same characters. A `key` therefore cannot end the script element.

## Attestations

A verifier reads attestations from an EAS indexer. It trusts no field it can recompute.

**uid.** An attestation's uid is keccak-256 of these fields, concatenated as Solidity's
`abi.encodePacked` does (integers big-endian, no padding):

| Field | Type |
|---|---|
| `schema` (the schema uid) | `bytes32` |
| `recipient` | `address` |
| `attester` | `address` |
| `time` | `uint64` |
| `expirationTime` | `uint64` |
| `revocable` | `bool`, one byte |
| `refUID` | `bytes32` |
| `data` | `bytes` |
| `bump` | `uint32` |

`time` is the attestation's own time, not the indexer's `timeCreated`. `bump` is EAS's collision
counter; a uid that matches with any `bump` from 0 to 7 is accepted.

**Schema uid.** keccak-256 of `abi.encodePacked(string definition, address resolver, bool
revocable)`. The row's schema uid must equal it for the definition, resolver and revocable flag the
indexer reports, since the definition names the field.

A row that fails either check fails `attestations`, and a value it holds is `not_checked`. Two
different rows under one uid also fail `attestations`, and whatever rests on that uid is
`not_checked`; when the uid is the Seed's or the Version's, every `values` and `storage` item is.

**Kinds.** A Seed attestation is one whose `refUID` is zero. Its schema definition is `bytes32
<model>`. A Version is an attestation under the schema `bytes32 version` (schema uid
`0x13c0fd59d69dbce40501a41f8b37768d26dd2e2bb0cad64615334d84f7b9bdf6`) whose `refUID` is the Seed.
A property is an attestation whose `refUID` is the Version, under any schema except the two that
refer to a Version without describing it: bag anchors
(`0xf7f6e2f226f29542fa8bd1763d042d04f47a0a9c3647753f68cc113e26f1739e`) and license offers
(`0xb3b8472515f084c19f9ba31508034a1fc9870d240ca7a24a63171eefb25a3dce`).

Only attestations by the Seed's attester count. Addresses, uids and `bytes32` values are compared
without regard to case.

**Time.** An attestation is made by `t` when its `timeCreated <= t`, and revoked by `t` when it is
revoked and its `revocationTime <= t`.

The current attestation at `t` of one schema on a Version is, among those made by `t` and not
revoked by `t`, the one with the greatest `timeCreated`, then the greatest `time`, then the lower
uid. When all of them are revoked by `t`, the same order picks among the revoked ones: the value
was retracted.

The Version of a seed at `t` is, ordering its Versions made by `t` by `timeCreated` and then uid,
the last one not revoked by `t`, else the last one. The newer Version that makes a result outdated
is the last one not revoked that comes after the Version shown in that order.

## Fields and keys

`data` is the ABI encoding of the fields in the schema definition. A property has one field; its
name and type are the attestation's.

A field is a **relation** when its type is `bytes32` or `bytes32[]` and its name is neither
`storage_transaction_id` nor `storage_provider_transaction_id`. It holds the uid, or uids, of other
seeds.

A field has **no value** when it is an empty `string` or a zero `bytes32` (a removal), or a relation
holding a non-zero number below 2^32 (a reference never filled). Such entries are also dropped from
a relation list.

The keys a record holds a field under:

- a field that isn't a relation: its name;
- a relation holding one uid: its name without a trailing `_id`;
- a relation holding a list: see below;
- and, for each of these, the camelCase alias: every `_` followed by a lowercase letter becomes that
  letter in upper case (`published_at`, `publishedAt`).

A list relation's name is `<singular key>_<model>_ids`. A receipt's `key` for it is accepted when
either

- it is the first word of the name (before `_ids`, split at `_`), made plural in English unless it
  ends in `s`, or the whole remainder made plural when there is one word
  (`co_author_identity_ids`: `cos`; `tags_ids`: `tags`); or
- for some split of the words before `_ids` into two non-empty parts, the second in PascalCase
  being `Model`: `key` in camelCase, made singular, followed by `Model` and `Ids` (or `key` itself
  when it already ends so), written in snake_case, is the field's name
  (`coAuthors` or `co_authors` for `co_author_identity_ids`).

**The attestation a key holds** matters when several current ones could: the same field name under
two schemas, or two fields that aren't lists sharing a key. Among those not revoked (else all),
among those with a value (else all), it is the one with the least `timeCreated`, then `time`, then
uid. A List has two field names on one Version when its related model was renamed between two
attestations; the record holds the newest, which with models is the one they are both the same key
for.

A field's key in an `omitted` item is its name, or for a relation the key above (a list: the plural
first word).

## Stored content

A **storage seed** is a seed whose schema is `bytes32 html`, `bytes32 image` or `bytes32 file`, or
whose Version has a current `storage_transaction_id`. That attestation holds the data item id,
under `string storage_transaction_id` as the 43 characters, or under the older `bytes32
storage_transaction_id` as the id's 32 bytes (base64url gives the id). A `bytes32` value below 2^32
holds no id. When both schemas are current, the rule for the attestation a key holds picks one
among those with a readable id.

**Data item.** The id and body are checked as an ANS-104 data item, and nothing a gateway says is
trusted:

1. The header is read from a gateway's GraphQL (`transaction(id) { id signature owner { key }
   recipient anchor tags { name value } }`) and the body from `GET /raw/<id>`, where only status 200
   counts.
2. A 65-byte signature with a 65-byte owner is signature type 3 (Ethereum). Other types are
   `not_checked`.
3. The id is base64url(SHA-256(signature)).
4. The message is the Arweave deep hash (SHA-384), as ANS-104 defines it, of `["dataitem", "1",
   "3", owner, target, anchor, tags, data]`, where `tags` is the Avro encoding ANS-104 gives them
   and an absent target or anchor is empty.
5. The signature is `r || s || v` (`v` 27 or 28, or 0 or 1) over the EIP-191 `personal_sign` digest
   of the message: keccak-256 of `"\x19Ethereum Signed Message:\n48"` followed by the 48 bytes. The
   recovered uncompressed public key must equal `owner`.

A body that fails is not the content: the next gateway is tried, and when none serves bytes that
pass, the item is `not_checked`.

## Checks

The result has five checks, each `passed`, `failed` or `not_checked`: `attestations`, `values`,
`storage`, `currency` and `revocation`. A request to EAS, an RPC or a gateway that fails, and an
attestation or Version the indexer doesn't have, give `not_checked`, never `failed`. A failed
request affects only what needed it. With the Seed or the Version unread, every check is
`not_checked`.

The chain is the receipt's `chainId`, even when the caller names another. With no known EAS
deployment for it and no endpoint given by the caller, every check is `not_checked`.

1. **Seed and Version.** `seedUid` is a Seed attestation and `versionUid` a Version of it by its
   attester, or `attestations` fails and the other checks are `not_checked`. A Version made after
   `asOf`, or not the Version of the Seed at `asOf` because a later one was made or it was revoked
   by then, fails `values` under the key `versionUid`.
2. **Properties.** For each entry, `uid` is a property of the Version whose field name is
   `easName`, `key` is one a record holds that field under, and the attestation is the current one
   of its schema at `asOf`, not revoked by then, the one the key holds, and has a value. Otherwise
   `values` fails for `key`. A uid by another attester, or one that refers to something else, also
   fails `attestations`. A uid superseded after `asOf` passes `values` and fails `currency`.
3. **Storage.** For each entry, the attestation the Version holds under `key` at `asOf` names
   `storageSeedUid`; `uid` is the `storage_transaction_id` current at `asOf` on that storage seed's
   Version at `asOf`, by the Seed's attester; and it holds `txId`. The body must pass the data item
   check, and its SHA-256 must be `sha256`. A claim that doesn't hold fails `storage`. A body no
   gateway serves, and an id that can't be recovered, are `not_checked`. `sha256` alone proves
   nothing: it is compared only with bytes that passed. An encrypted body is checked as the
   envelope that is stored. When `storageSeedUid` is the Seed, there is
   no pointing attestation: a `key` that another attested field of the Version holds fails `values`.
4. **Related seeds.** For each entry, the attestation the Version holds under `key` names
   `seedUid`, or `values` fails. The entry is then checked as a seed of its own at its
   `versionUid` and `asOf`, with no values named, and reported under `related`. Its `values` is
   `passed` with the detail "the Version was checked" when its Version holds at `asOf`. The stored
   content behind every one of its fields is checked, as is its own when it is a storage seed. A
   related seed that is outdated makes `currency` fail.
5. **Content with no storage entry.** A value claimed in `properties`, or named by a `related`
   entry, that names a storage seed, and the content of a Seed that is itself a storage seed, has
   its storage checked even when `storage` leaves it out: the storage seed's Version at `asOf`, its
   current id and the data item. A storage seed by another attester is `not_checked`; a reference
   to a seed the indexer doesn't have adds no item.
6. **Omitted fields.** Fields with a value on the Version at `asOf` that the receipt doesn't name
   are listed under `values` as `omitted`. They don't fail anything: `passed` covers only the fields
   named. `values` is `not_checked` when the receipt names none.
7. **Currency.** `failed` means outdated: a newer Version exists (`latestVersionUid`), a property
   was attested on the Version after `asOf`, a claimed value differs from the one on the newest
   Version now, a storage seed has a newer Version or `storage_transaction_id`, or a related seed
   is outdated. `changed` lists the keys concerned: storage entries, then related entries, then
   content with no entry, then claimed values. Otherwise it is `not_checked` when any of this
   couldn't be read.
8. **Revocation.** `failed` when the Seed, the Version or an attestation a claim rests on is revoked
   now, as the indexer or the RPC reports it. Without an RPC endpoint it is otherwise `not_checked`,
   as is each item, with the detail "the EAS indexer was trusted for this (no rpcUrl)".

**RPC.** With an RPC endpoint, `eth_chainId` must answer the chain being checked, else revocation
and on-chain confirmation are `not_checked`. Each attestation a claim rests on is read with
`getAttestation(uid)` from the chain's EAS contract. A difference from the indexer's row in schema,
attester, recipient, `refUID`, `time`, `expirationTime`, `revocable` or `data` fails
`attestations`, as does an attestation the contract doesn't have (`not_checked` when its `time` is
within 15 minutes of now). A non-zero `revocationTime` fails `revocation`. A failed RPC request
makes `revocation` `not_checked`.

## Result

```
{ seedUid, versionUid, chainId, asOf, attester?,
  attestations: { status, detail, items? },
  values:       { status, detail, items? },
  storage:      { status, detail, items? },
  currency:     { status, detail, latestVersionUid?, changed? },
  revocation:   { status, detail, items? },
  related:      { <key>: <result> } }
```

An item is `{ key, status, uid?, detail? }`. A `values` item's status may also be `omitted`. A
check's status is `failed` if any of its items failed, else `not_checked` if any is, else `passed`.
`values` also needs at least one item that passed (a related seed's doesn't). `attester` is left out
when the Seed couldn't be read or recomputed. `detail` strings are for people and are not compared
by the vectors. A check that couldn't run has no `items`.

Items are compared in order:

- `attestations`: one per attestation read, in the order first read: the Seed (`seed`), the Version
  shown (`version`), its other Versions oldest first (`version`), the Version's properties newest
  `timeCreated` first (rows of one second in the indexer's order), then those of a newer Version
  (both keyed by field name), then what the
  claims add. A property a claim rests on takes the receipt's `key`. A storage seed's attestations
  are `<key> storage property` for the claimed id and `<key> storage` for the rest. A refused uid is
  appended under its claim's `key` (`<key> storage seed` for a foreign storage seed).
- `revocation`: the attestations a claim rests on, in the same order and under the same keys. The
  Seed and Version are always there.
- `values`: `versionUid` when it fails, then `properties` in receipt order, then the pointing
  attestations of `storage` and `related` entries not already listed (and related entries the
  Version doesn't name), then `omitted` fields in the order of the Version's properties.
- `storage`: one per key, the `storage` entries in receipt order, then content checked without an
  entry.

Items are keyed by the receipt's `key`; a `storage` entry or related seed named by a list is keyed
`key[n]`, `n` its position in the attested list. When two related entries give one name, the later
one is `<name>#i`, `i` its position in `related`. A `seedUid` that isn't a Seed, or a `versionUid`
that isn't its Version, gives one failed `attestations` item keyed `seed` or `version`.

## Test vectors

Each file in `__tests__/vectors/` (in the repository, not the npm package) is
`{ receipt, eas, gateway, unreachable?, expected }`.
`__tests__/fixtures/generateVectors.ts` writes them (from `packages/verify`,
`bun __tests__/fixtures/generateVectors.ts`).

- `eas`: attestations as the indexer gives them, with `schemaDefinition`, `schemaResolver` and
  `schemaRevocable` beside the attestation's fields.
- `gateway`: data items as `{ txId, header, bodyBase64 }`. `header` holds `signatureType`,
  `signature`, `owner`, `target`, `anchor` (base64url) and `tags`; `bodyBase64` is standard base64.
- `unreachable`: services that don't answer, `indexer` or `gateways`.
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
| `related.json` | A related author, named by the Version and checked on its own. |
| `gateway-down.json` | No gateway answers: `storage` is `not_checked`. |
| `indexer-down.json` | The indexer doesn't answer: every check is `not_checked`. |
| `wrong-storage-pointer.json` | The Version doesn't name the claimed storage seed: `storage` fails. |
