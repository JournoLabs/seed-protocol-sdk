# 0041. Attestation data is encoded by @seedprotocol/eas

- **Status:** Accepted
- **Date:** 2026-12-09 (accepted 2026-12-10)
- **Scope:** `@seedprotocol/eas` (`encodeEasData`, `decodeEasData`, `parseEasSchema`, `NO_EXPIRATION`,
  the attestation request types), `@seedprotocol/sdk` (`getPublishPayload`, the `node-eas-lodash`
  export), `@seedprotocol/publish` (every service that builds or reads attestation data)

## Context

`@seedprotocol/sdk` and `@seedprotocol/publish` depend on `@ethereum-attestation-service/eas-sdk`
for one class, `SchemaEncoder`, plus the static `SchemaRegistry.getSchemaUID`, three constants and
two types. Attestations are sent through publish's own `encodeEasMultiAttest`, and schemas are
registered through viem.

eas-sdk 2.10.0, the newest release, pins `eas-contracts` 1.7.1, and every eas-contracts release
up to 1.9.0 lists `hardhat` as a runtime dependency although its published code never loads it.
Installing eas-sdk alone (npm, 2026-12-09) brings 291 packages, 353 MB on disk and 34 advisories
from `npm audit --omit=dev`, 10 of them high: hardhat's EDR binaries, solc, mocha, Sentry, adm-zip,
undici 5 and the rest. The viem-only `eas-sdk-v2` 1.2.0 pins the same eas-contracts.

eas-sdk's ESM build also named-imports CommonJS `lodash`, which Node rejects. The SDK works around
it with a lazy CommonJS load (`helpers/easSdk.ts`), and Node processes that load publish need
`node --import @seedprotocol/sdk/node-eas-lodash`.

`SchemaEncoder#encodeData` is ABI encoding of the schema's fields, and `getSchemaUID` with the zero
resolver and `revocable: true`, which is how every Seed schema is registered (ADR 0035), is
`seedSchemaUid`.

## Decision

### 1. One coder, in `@seedprotocol/eas`

`encodeEasData(definition, fields)` and `decodeEasData(definition, data)` in
`packages/eas/src/easData.ts` build and read attestation data everywhere. They use no viem and no
ethers; `@seedprotocol/eas` stays free of both. `fields` has eas-sdk's shape (`{ name, type, value }`
per schema field, in order), and each name and type must match the schema. Decoded integers are
bigints, addresses EIP-55 checksummed, and `bytes` and `bytesN` lowercase hex.

Supported types: `bool`, `address`, `string`, `bytes`, `bytes1`–`bytes32`, `uint8`–`uint256`,
`int8`–`int256` (`uint` and `int` mean the 256-bit types), and a one-level dynamic array `T[]` of
any of them. A tuple, a nested or fixed-size array or `ipfsHash` throws
`UnsupportedEasTypeError`. Seed attests `bytes32`, `bytes32[]`, `string`, `bool`, `address`,
`bytes`, `uint64` and `uint256`.

### 2. Output matches eas-sdk

For every input both accept, the output is byte-for-byte what eas-sdk 2.10.0 writes. Golden vectors
from eas-sdk (`packages/eas/__tests__/fixtures/easDataVectors.json`: a fixed matrix per type, every
Seed service schema and 150 seeded random cases) check encoding, decoding and which inputs fail.
eas-sdk's lenient inputs are kept:

- A `bytes32` field given a string that isn't `0x` hex is UTF-8 encoded and zero-padded, at most 31
  bytes. Only a top-level `bytes32` field gets this, not elements of `bytes32[]`.
- Integers may be bigints, safe-integer numbers, or decimal or `0x` strings. A number of 2^53 or
  more, a fraction and a value outside the type's range fail.
- An address may omit `0x`; a mixed-case address must have a correct EIP-55 checksum.
- Decoding ignores bits above an integer type's width and reads any non-zero `bool` word as true.

### 3. Stricter than eas-sdk in three places

- `bool` takes only `true` or `false`. eas-sdk encodes any truthy value as true, so a Boolean
  property whose stored value wasn't recognised (`'yes'`, and even `'false'` reaching the encoder as
  a string) attested `true`. `getPublishPayload` reports such a value as a publish validation
  error naming the property.
- A string with an unpaired UTF-16 surrogate is refused. eas-sdk refuses an unpaired high
  surrogate and writes an unpaired low one as bytes it can't decode.
- The unsupported types in section 1.

### 4. eas-sdk leaves the dependency tree

`getSchemaUID` calls become `seedSchemaUid`, the constants and the `AttestationRequest` and
`AttestationRequestData` types come from `@seedprotocol/eas`, and eas-sdk is removed from every
package. `helpers/easSdk.ts`, the lodash hook, the `@seedprotocol/sdk/node-eas-lodash` export and
`scripts/check-eas-sdk-node-import.js` go with it.

## Consequences

- Installing `@seedprotocol/sdk` no longer brings hardhat or any of eas-sdk's 291 packages.
  `@seedprotocol/publish` still depends on viem and ethers directly; the rest of the tree goes.
- Node processes load the SDK and publish without a loader hook.
- **Breaking:** `@seedprotocol/sdk/node-eas-lodash` is removed. A process started with
  `--import @seedprotocol/sdk/node-eas-lodash` fails at startup until the flag is dropped.
- A Boolean value the SDK doesn't recognise fails publish instead of attesting `true`.
- We own ABI coding for the types above. Supporting another type means extending the coder and
  the vectors; the generator script lives outside the repo because eas-sdk is no longer installed
  here.
- Encode error messages differ from ethers'. They reach users as the text of publish validation
  errors; nothing matches on them.

## Alternatives considered

- **viem's `encodeAbiParameters`.** Less ABI code of our own, but viem would become a runtime
  dependency of `@seedprotocol/eas` or the SDK, which have none (query keeps viem an optional peer).
  We would still write the input coercion, which is where parity with eas-sdk is decided.
- **Copying eas-sdk's `SchemaEncoder`.** Same code, so parity is free, but it runs on ethers'
  `AbiCoder` and would add ethers to the SDK and `@seedprotocol/eas`.
- **Waiting for upstream.** Moving hardhat to `devDependencies` in eas-contracts is a one-line
  change, but no release has made it, eas-sdk would then need a release that bumps it, and eas-sdk
  would still bring ethers, lodash and the loader hook.
- **An `overrides` entry.** Ours doesn't reach consumers; asking each consumer to override hardhat
  works at runtime but leaves eas-sdk's other advisories.
