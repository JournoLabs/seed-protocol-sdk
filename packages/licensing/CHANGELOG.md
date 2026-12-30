# Changelog

All notable changes to this package are documented in this file.

## 0.8.7 (2026-12-30)

No user-facing changes; released at the same version as the other packages.

## 0.8.6 (2026-12-27)

No user-facing changes; released at the same version as the other packages.

## 0.8.5 (2026-12-11)

#### Breaking

- **Breaking:** Requires Node 22.12 or later. `engines.node` is `>=22.12.0`; it was `>=20.12.0`. Node 20 reached end of life in April 2026.

#### Fixes

- `summarySentence` no longer says "with no conditions" next to "Other conditions apply." Terms with an uncovered duty, prohibition or end-of-term block end with "Other conditions apply." and never say "with no conditions". Terms with only an uncovered permission end with "The license text grants other rights too."; only uncovered creator promises, "The license text has other terms."
- `validateTerms` tells you to write `AND`, `OR` and `WITH` in upper case when an SPDX expression that fails to parse contains them in lower case, instead of reporting only the first unknown license id.

#### Other

- @noble/hashes 2 (from 1.8). Hashes, and the ids and UIDs built from them, are byte-identical. 2.x is ESM only.

### Commits

#### Fixes

- upper-case operator hint matches whole tokens; recordPublishRequests uses the not-ready guard (bb40efc9)
- summarySentence endings match what is uncovered; hint at upper-case SPDX operators (c637ffc4)

## 0.8.4 (2026-12-05)

#### Breaking

- **Breaking:** `validateTerms` rejects an `spdx`, share-alike `license` or `transition.changeLicense` that isn't written canonically (SPDX list case, single spaces, no redundant parentheses), so `cc-by-4.0` no longer validates and hashes differently from `CC-BY-4.0`. The error gives the canonical spelling. `termsHash` does not normalize; it throws on such terms like `validateTerms` does.

#### Other

- `canonicalSpdx(expression)` returns the canonical spelling of an SPDX expression.
- `createLicenseCatalog` throws on a duplicate terms hash, as it does on a duplicate id or SPDX id. Before, `byTermsHash` returned the later module.
- `summarySentence` says "republish" only when the terms grant sharing. Terms granting other actions only (for example `seed:aiTrain`, `seed:search`, `derive`, `reproduce`) get "Others may use it only as the license text allows." Terms granting `use` with conditions say "use it for any purpose".
- `terms.schema.json` caps integers at 9007199254740991, as `validateTerms` does.
- `ACTIONS`, `USER_CLASSES` and `RULE_IDS` are exported.
- `offerInForce` and `licenseHistory`: which license offer is in force at a time, by the rule in ADR 0039.

### Commits

#### Features

- query: getLicense and getLicenseHistory (b1f5e35c)
- offerInForce and licenseHistory, ADR 0037 (7ad4bf35)

#### Fixes

- publish: recognise restored repeating errors in the built package (98cc540c)
- say adapt, not republish, without share; canonical changeLicense (03044664)
- canonical SPDX terms, summary sentence for non-sharing terms, duplicate hash, schema bound (23a667a7)

## 0.8.3 (2026-11-23)

- New package: license terms, `termsHash`, SPDX parsing, the Creative Commons catalog, deeds and the license chooser.
