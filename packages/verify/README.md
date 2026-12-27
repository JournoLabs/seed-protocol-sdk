# @seedprotocol/verify

Checks a Seed Protocol record against EAS and Arweave without the SDK. It depends only on
`@seedprotocol/eas/lite`, `@noble/hashes` and `@noble/curves`.

The package is not on npm yet. It exports:

- `verifySeed(record, options)`: checks a record read with `@seedprotocol/query`.
- `verifyReceipt(receipt, options)`: checks the claims a page embeds, described in
  [SPEC.md](SPEC.md).
- `readReceipt(document | json)` and `parseReceipt(value)`: read receipts.

Each returns a `SeedVerification`, one result per check, with no overall verdict.
