# 0042. Anyone verifies Seed content with a standalone package

- **Status:** Accepted
- **Date:** 2026-12-27
- **Scope:** `@seedprotocol/verify` (new), `@seedprotocol/eas`, `@seedprotocol/query`

## Context

Seed content is attested on EAS and stored on Arweave, but an app or a reader has no way to check
that what a page shows is what its author attested. Two failures should be visible to the person
looking: a value changed after it left the chain, and a page showing an older Version than the
author's latest. The check must not depend on trusting Seed's servers or the site serving the page,
and must be small enough to load when a reader asks for it.

## Decision

`@seedprotocol/verify` is a standalone package. It doesn't import the SDK or query. It reads the EAS
indexer, an optional RPC and Arweave gateways with `fetch`, and decodes attestations itself. The
decode rules it shares with query (attestation data, values, names, uids) come from
`@seedprotocol/eas/lite`, an entry of `@seedprotocol/eas` that reaches no GraphQL client, TanStack
Query or undici.

A receipt, which a page embeds beside its content, holds no values. It is a set of claims (chain,
Seed, Version, attestation uids, transaction ids, the time the content was read), and each claim is
checked against the chain. A wrong receipt fails or comes back outdated.

Each check (`values`, `attestations`, `storage`, `currency`, `revocation`) is reported on its own as
`passed`, `failed` or `not_checked`, with no overall verdict in the result. A service failure
(network error, non-2xx response, malformed response, abort) makes the affected check
`not_checked`, never `failed`. An attestation or gateway response that was read and doesn't match
is `failed`. Only the Seed's attester counts for its Versions, properties and storage seeds, and the
package names that attester address, never the Arweave data item's signer.

Surfaces derive one of five display states from the checks:

| State | Condition |
|---|---|
| verified | every check that ran passed, and `values` and `storage` ran |
| outdated | `currency` failed and nothing else did |
| altered | `values`, `storage` or `attestations` failed |
| unverifiable | a check needed for verified was `not_checked` |
| withdrawn | `revocation` failed: the Seed, the Version or a shown value is revoked |

Altered takes precedence over withdrawn, and withdrawn over outdated.

## Consequences

"Latest Version" means the latest the indexer reports. An indexer can leave out newer Versions or
revocations. An RPC endpoint confirms revocation on chain for the uids shown, but showing that no
newer Version exists would need a log scan over the EAS contract's `Attested` events, which public
RPCs limit by block range. There is no log-scan mode, and the docs state this limit.

The verifier can't prove who an attester is, and can't see the page a reader came from: it shows what
the author attested, and the reader compares.

A change to how query builds a record needs the same change in the shared rules, or correct records
fail verification. A test reading the same fixtures through query and the verifier holds the two in
step.

## Alternatives considered

- **Verification inside `@seedprotocol/query`.** It would be heavy for readers, and would check a
  site's records with the same code that produced them, so a bug in assembly would pass its own
  check.
- **A check service hosted by Seed.** Readers would trust a server instead of checking.
