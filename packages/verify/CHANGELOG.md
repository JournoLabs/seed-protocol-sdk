# Changelog

All notable changes to this package are documented in this file.

## 0.8.7 (2026-12-30)

- `ReceiptError`, `parseReceipt` and `SeedReceipt` are defined in `@seedprotocol/eas/lite` and exported here under the same names.
- `SPEC.md` describes how a receipt is written: lowercase uids and hashes, field order, and the characters escaped so the JSON can go inside a script element.
- `models` may give a model `previousNames`. A List attested under an earlier and a current name of its related model is checked against the newest, as query reads it; it was `ambiguous list key`.

### Commits

#### Features

- query, eas, rdf: read a renamed model under all its names (b6af2e1a)
- query: readAt on SeedRecord (d3c9469a)
- eas: receipt format and writer in eas/lite (d5c1a135)

#### Fixes

- query: no readAt on nested related seeds (562d786a)

#### Other

- making and embedding receipts (af7076dc)

## 0.8.6 (2026-12-27)

- New package. It exports the option and result types for checking a Seed record: `SeedVerification`, `VerifyOptions`, `VerifySeedOptions`, `VerifyCheck`, `CurrencyCheck`, `VerifyItem`, `CheckStatus` and `ItemStatus`.
- `verifySeed` checks a record's values, attestations, stored content, currency and revocation. Options: `asOf`, `bodies`, `models`, `gateways`, `linkBases`, `rpcUrl`, `chainId`, `easEndpoint`, `fetch` and `signal`. A failed request gives `not_checked`, never `failed`, and without `rpcUrl` `revocation` is `not_checked` unless a revocation is reported.
- `verifyReceipt`, `readReceipt`, `parseReceipt` and `ReceiptError` check the claims a page embeds. The receipt format and its test vectors are in `SPEC.md`.
- `seedVerificationState` derives one state from a result and its related seeds (`altered`, `withdrawn`, `outdated`, `unverifiable` or `verified`), with the reasons.

### Commits

#### Features

- seedVerificationState (69ab4b14)
- receipts, their spec and test vectors (7ddfb3e7)
- verifySeed (3f22f5b7)
- compare Html with re-hosted Arweave links (c582278b)
- check Arweave bodies against their transaction ids (c3c51744)
- confirm attestations on chain over RPC (f979c472)
- read and recompute EAS attestations (fec2eaf8)
- add the @seedprotocol/verify package (e360d02d)

#### Fixes

- keep failed reads from altering, and need rpcUrl to pass revocation (e9de9a28)
- name unchecked currency and revocation in the reasons (1211e38b)
- walk related content, keep failed reads to their claim, and complete the receipt spec (74d1da59)
- close record URL gaps, trust the default gateways, and pass older private records (c87d5542)
- check earlier bodies of a storage seed, and test the review findings (536910ce)
- close forged-row, fallback and link-host holes in verifySeed (ccbb2cbb)
- read stored links under the reader's bases, bound end-tag cost (289680dc)
- normalize shown links only under trusted bases (55bdf620)
- read bodies only from a 200, cap data item tags, add known-answer vectors (9059e85c)
- eas: pick among same-second attestations without using row order (a364eea0)

#### Other

- state which links fail and what an RPC failure leaves unconfirmed (254846e0)
- README, changelog, live trial check (8532cfa9)
