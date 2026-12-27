# @seedprotocol/verify

Checks a Seed Protocol record against EAS and Arweave without the SDK. It depends only on
`@seedprotocol/eas/lite`, `@noble/hashes` and `@noble/curves`.

The package is not on npm yet. It exports:

- `verifySeed(record, options)`: checks a record read with `@seedprotocol/query`.
- `verifyReceipt(receipt, options)`: checks the claims a page embeds, described in
  [SPEC.md](SPEC.md).
- `readReceipt(document | json)` and `parseReceipt(value)`: read receipts.
- `seedVerificationState(result)`: the state to show for a result, with its reasons.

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
