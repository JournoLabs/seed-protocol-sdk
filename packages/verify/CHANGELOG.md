# Changelog

All notable changes to this package are documented in this file.

## Unreleased

- New package. It exports the option and result types for checking a Seed record: `SeedVerification`, `VerifyOptions`, `VerifySeedOptions`, `VerifyCheck`, `CurrencyCheck`, `VerifyItem`, `CheckStatus` and `ItemStatus`.
- `verifySeed` checks a record's values, attestations, stored content, currency and revocation. Options: `asOf`, `bodies`, `models`, `gateways`, `linkBases`, `rpcUrl`, `chainId`, `easEndpoint`, `fetch` and `signal`. A failed request gives `not_checked`, never `failed`, and without `rpcUrl` `revocation` is `not_checked` unless a revocation is reported.
- `verifyReceipt`, `readReceipt`, `parseReceipt` and `ReceiptError` check the claims a page embeds. The receipt format and its test vectors are in `SPEC.md`.
- `seedVerificationState` derives one state from a result and its related seeds (`altered`, `withdrawn`, `outdated`, `unverifiable` or `verified`), with the reasons.
