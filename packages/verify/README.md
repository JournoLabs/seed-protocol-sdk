# @seedprotocol/verify

Checks a Seed Protocol record against EAS and Arweave without the SDK. It depends only on
`@seedprotocol/eas/lite`, `@noble/hashes` and `@noble/curves`.

The package is not on npm yet and exports types only: `SeedVerification`, the result of each check;
`VerifyOptions` and `VerifySeedOptions`; and the types they are built from.
