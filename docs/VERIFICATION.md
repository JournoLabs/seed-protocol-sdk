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
that assembled it. A record read from the local database (`source: 'local'`, or `'auto'` when it
resolves locally) has no `readAt`: pass `{ asOf }`. With neither, the call throws a `TypeError`. An
`asOf` that is negative or not a finite number throws a `RangeError`. `chainId` defaults to the
chain EAS is read from.

The result is `{ receipt: null, reason }` when the Seed can't be described: the EAS indexer is
unreachable or doesn't have the Seed at `asOf`, which can happen just after a publish, or the
record's Version wasn't the Seed's Version then.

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

A related seed with no stored body gets an entry naming it and its Version, which claims none of its values. To claim
what the page shows of a related seed, read it with `getSeed` and make a second receipt.

Query takes a stored body as read from its transaction. When `data` holds an Html field's hydrated
text, the receipt claims the transaction behind the field and doesn't compare your string with its
bytes.

### `leftOut`

Keys no attestation holds, such as `seedUid` or values your app computed, are skipped. A key that an
attestation holds but the receipt can't claim is listed in `leftOut` as `{ key, reason }`, and the
rest of the receipt stands. The reasons are:

- The value shown differs from the attestation at `asOf`, for example a field patched after the
  record was read when you pass a later `asOf`.
- A stored field shows something other than the attested content: another URL or transaction, an
  empty string, or text in an Image or File field.
- A list of Html holds hydrated text, which doesn't say which attested entry it is. Read with
  `hydrateStorage: false` to claim these.
- No transaction id can be read from the attestation, or no gateway serves the body.
- The indexer doesn't have a related seed at `asOf`, or couldn't be read for related seeds.

## Embed it

Put one receipt per Seed shown beside the content it describes. In React, `SeedHtml` embeds it right
after its container:

```tsx
import { SeedHtml } from '@seedprotocol/react'

<SeedHtml html={String(record.data.html)} sanitize={sanitize} receipt={result.receipt ?? undefined} />
```

For content `SeedHtml` doesn't render:

```tsx
import { SeedReceipt } from '@seedprotocol/react'

{result.receipt && <SeedReceipt receipt={result.receipt} />}
```

For server-rendered strings or static HTML:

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
