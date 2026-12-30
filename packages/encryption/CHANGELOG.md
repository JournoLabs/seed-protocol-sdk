# Changelog

All notable changes to this package are documented in this file.

## 0.8.7 (2026-12-30)

No user-facing changes; released at the same version as the other packages.

## 0.8.6 (2026-12-27)

### Commits

#### Other

- opening a registered encryption identity on another device (36e4e41a)

## 0.8.5 (2026-12-11)

#### Breaking

- **Breaking:** Requires Node 22.12 or later. `engines.node` is `>=22.12.0`; it was `>=20.12.0`. Node 20 reached end of life in April 2026.

## 0.8.4 (2026-12-05)

- `createEnvelopeDecryptor`'s decryptor returns null for bytes that aren't an envelope, as its type says. It threw `EnvelopeError('NOT_ENVELOPE')`. A damaged envelope still throws.
- SPEC.md is marked stable and says its test vectors are in the repository, not the package.

### Commits

#### Fixes

- publish: recognise restored repeating errors in the built package (98cc540c)
- null for non-envelope bytes; encryption doc fixes (ebd00677)

## 0.8.3 (2026-11-23)

- `createEnvelopeDecryptor(identities)` returns the decryptor for the SDK's `setEnvelopeDecryptor`: it opens an envelope wrapped to any of the identities' recipient keys and returns null when none is a recipient.
- `createPrivateUploadEncryptor({ recipients, bind, padding })` returns the `encryptPrivateUpload` for `@seedprotocol/publish`: each upload becomes its own envelope with a fresh file key and envelope id, wrapped to every recipient, its real content type inside and a `Seed-Encryption: seed-private/v1` tag outside. It needs only public keys.
- New package. `encryptEnvelope` and `decryptEnvelope` implement the `seed-private/v1` envelope described in `SPEC.md`: a header of recipient stanzas and a `bind` line, authenticated by an HMAC under the file key, and a payload of 64 KiB AES-256-GCM chunks whose first bytes hold the content type and body length. The plaintext is zero-padded to its PADMÉ length by default (at most 12% extra), so the envelope size shows a size class rather than the exact length; `padding: 'none'` turns that off. Decryption fails with an `EnvelopeError` whose `code` names the problem (`HEADER_MAC`, `TRUNCATED`, `BAD_CHUNK`, `TRAILING_DATA`, `BIND_MISMATCH`, ...).
- The `mlkem768x25519` recipient stanza: `generateRecipientKeyPair`, `wrapFileKey`, `unwrapFileKey` and `unwrapWithSecretKeys` seal the file key to an X-Wing public key with HPKE (KEM `0x647a`, HKDF-SHA256, AES-256-GCM), following age's construction. Adds `@noble/post-quantum` as a dependency.
- Encryption identity and keystore manifest. `createEncryptionIdentity` makes a 32-byte identity secret from which the recipient key, an X25519 tag key, an Ed25519 binding key and a key id are derived. `signKeyBinding(identity, { account, chainId })` signs that the identity belongs to an account on a chain, and `verifyKeyBinding` checks such a signature; an account's encryption key registration carries it. `encryptionKeyId` and `keyBindingMessage` give the key id and the signed bytes SPEC.md defines. `generateRecoveryPhrase` and `recoveryKeyFromPhrase` handle a 24-word BIP39 recovery phrase. `buildKeystoreManifest` writes the public manifest (a `seed-private/v1` envelope holding the identity secret) with one stanza per authenticator: the recovery key, a passkey's PRF output (`passkey-prf`, with `enrollPasskey` and `passkeyPrf` for WebAuthn) or a deterministic EOA signature (`eoa-signature`). `eoaSignatureStanza` needs `acceptWalletKeyRisk: true` and throws `BAD_KEYSTORE` without it, because anyone with the wallet's key can then open the identity and read every private Version wrapped to it. `openKeystoreManifest` unlocks it and checks the contents against the key id. `saveIdentityOnDevice` and `loadIdentityFromDevice` keep an unlocked identity in IndexedDB under a non-extractable key. Adds `@noble/curves` and `@scure/bip39` as dependencies.
- `registerEntitlementAdapter(kind, adapter)` and `isEntitled(policy, address, blockTag)`: one adapter per access-policy kind decides who may receive keys.
