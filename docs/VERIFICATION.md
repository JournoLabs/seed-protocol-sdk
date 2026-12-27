# Verification receipts

A receipt is a set of claims a page embeds beside content from Seed: the Seed and Version shown, the
EAS attestations that hold the values, the Arweave transactions that hold the stored bodies, and the
related seeds. It holds no values. The format is
[`SPEC.md`](../packages/verify/SPEC.md) in `@seedprotocol/verify`.

A badge drawn by the page that embeds the receipt proves nothing to a reader, because the page can
draw it whatever a check would say. A reader's check runs in code the page doesn't control.

## Make a receipt

```ts
import { getSeed, seedReceipt } from '@seedprotocol/query'

const record = await getSeed(seedUid)
if (record) {
  const result = await seedReceipt(record)
  if (result.receipt) {
    // result.receipt: embed it; result.leftOut: what it doesn't claim
  } else {
    console.warn(result.reason)
  }
}
```

`seedReceipt` reads the Seed from EAS again, as it was at `asOf`, and claims a value only when the
record shows the value attested then. `asOf` (unix seconds) is the time the content was read. It
defaults to the record's `readAt`, and a record from query's cache keeps the `readAt` of the read
that assembled it. Related seeds nested in `data` carry no `readAt` of their own; the parent's
covers them. A record read from the local database (`source: 'local'`, or `'auto'` when it
resolves locally) has no `readAt`: pass `{ asOf }`. With neither, the call throws a `TypeError`. An
`asOf` that is negative or not a finite number throws a `RangeError`. `chainId` defaults to the
chain EAS is read from.

The result is `{ receipt: null, reason }` when the Seed can't be described. `reason` is one of:

- `couldn't read the EAS indexer: <message>`
- `the EAS indexer has no Seed <uid> at <asOf>`, which can happen just after a publish
- `Version <uid> was not the Seed's Version at <asOf>`
- `<uid> isn't an EAS uid`, for a `seedUid` or `versionUid` that isn't `0x` and 64 hex digits

`seedReceipts(records, options)` takes a list, such as a page of `queryBySchema` items, and returns
a result for each in order. Records that share an `asOf` are read from EAS together.

### Pass what the page shows

A receipt names the fields of the record you pass, so trim `data` to what the page displays:

```ts
const shown = { ...record, data: { title: record.data.title, html: record.data.html } }
const result = await seedReceipt(shown)
```

When the Seed is itself an Html, Image or File, its stored body is claimed even if `data` doesn't
include `storage_transaction_id`.

A related seed with no stored body gets an entry naming it and its Version, which claims none of
its values. To claim what the page shows of a related seed, read it with `getSeed` and make a
second receipt.

Query takes a stored body as read from its transaction. When `data` holds a single Html field's
hydrated text, the receipt claims the transaction behind the field and doesn't compare your string
with its bytes. That holds only for a record read from EAS: a record with no `readAt` got its text
from the local database, so the field is left out as other content. Read it with
`hydrateStorage: false` to claim the transaction by its URL.

### `leftOut`

Keys no attestation holds, such as `seedUid` or values your app computed, are skipped. A key that an
attestation holds but the receipt can't claim is listed in `leftOut` as `{ key, reason }`, and the
rest of the receipt stands. The reasons are:

- `differs from the attestation at asOf`: the value shown isn't the attested one, for example a
  field patched after the record was read when you pass a later `asOf`. A list entry naming a seed
  the attestation doesn't, an expanded related seed whose `versionUid` isn't its Version at `asOf`,
  and an empty list shown for an attested one are left out the same way.
- `shows other content than the attestation at asOf`: a stored field shows another URL or
  transaction, an empty string, text in an Image or File field, or hydrated text in a record with
  no `readAt`.
- `shows a body without naming which attested entry it is`: a list of Html holds hydrated text.
  Read with `hydrateStorage: false` to claim these.
- `the storage seed is attested by <address>, not by the Seed's attester`: a stored body that
  another wallet attested isn't the Seed's.
- `no recoverable transaction id`: the attestation holds no transaction id that can be read.
- `no gateway served <txId>`: the upload's `Content-SHA-256` tag couldn't be read and no gateway
  served the body.
- `the EAS indexer has no Seed <uid> at <asOf>` or `couldn't read the EAS indexer: <message>`: a
  related seed couldn't be read.

## Embed it

Put one receipt per Seed shown beside the content it describes. In React, `SeedHtml` embeds it right
after its container:

```tsx
import { SeedHtml } from '@seedprotocol/react'

const html = typeof record.data.html === 'string' ? record.data.html : ''

<SeedHtml html={html} sanitize={sanitize} receipt={result.receipt ?? undefined} />
```

For content `SeedHtml` doesn't render:

```tsx
import { SeedReceipt } from '@seedprotocol/react'

{result.receipt && <SeedReceipt receipt={result.receipt} />}
```

For server-rendered strings or static HTML, with `@seedprotocol/eas` as a direct dependency of your
app. `seedReceiptScript` escapes the receipt only, so `body` must already be sanitized:

```ts
import { seedReceiptScript } from '@seedprotocol/eas/lite'

const html = `<article>${body}</article>${result.receipt ? seedReceiptScript(result.receipt) : ''}`
```

Each writes a `<script type="application/seed-receipt+json">` block, with the characters that could
end the element escaped. A receipt with a missing or wrongly encoded field throws `ReceiptError`; in
React it throws during render.

## Check it

```ts
import { readReceipt, seedVerificationState, verifyReceipt } from '@seedprotocol/verify'

for (const receipt of readReceipt(document)) {
  const result = await verifyReceipt(receipt, { rpcUrl: 'https://sepolia.optimism.io' })
  const { state, reasons } = seedVerificationState(result)
}
```

`verifyReceipt` checks the receipt's claims against EAS and Arweave. It doesn't read the content on
the page. See [Check a page's receipt](../packages/verify/README.md#check-a-pages-receipt) and the
[checks and states](../packages/verify/README.md#checks).
