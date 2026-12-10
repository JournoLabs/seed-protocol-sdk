export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'
export const ZERO_BYTES = '0x'
export const ZERO_BYTES32 =
  '0x0000000000000000000000000000000000000000000000000000000000000000'

/** `expirationTime` of an attestation that never expires. */
export const NO_EXPIRATION = 0n

/**
 * @deprecated Evaluated once at import and ignores SDK / publish chain config. Use `getEasEndpoint()`.
 */
export const EAS_ENDPOINT =
  (typeof process !== 'undefined' && process.env?.NEXT_PUBLIC_EAS_ENDPOINT) ||
  (typeof process !== 'undefined' && process.env?.EAS_ENDPOINT) ||
  'https://optimism-sepolia.easscan.org/graphql'

/** Schema definition of the Version attestation (zero resolver, revocable). */
export const VERSION_SCHEMA_DEF = 'bytes32 version'

/**
 * UID of {@link VERSION_SCHEMA_DEF}. Schema UIDs hash the definition, resolver and revocable flag,
 * so this is the same on every chain; the schema must still be registered on each one.
 */
export const VERSION_SCHEMA_UID =
  '0x13c0fd59d69dbce40501a41f8b37768d26dd2e2bb0cad64615334d84f7b9bdf6'

/**
 * Schema of a bag anchor (ADR 0029): refUID is the Version, attested by the Version's attester.
 * Revocable, zero resolver, like {@link VERSION_SCHEMA_DEF}.
 */
export const ARCHIVE_ANCHOR_SCHEMA_DEF =
  'uint64 covered_until,bytes32 manifest_tx,bytes32 tagmanifest_sha256'

/** UID of {@link ARCHIVE_ANCHOR_SCHEMA_DEF}, the same on every chain. */
export const ARCHIVE_ANCHOR_SCHEMA_UID =
  '0xf7f6e2f226f29542fa8bd1763d042d04f47a0a9c3647753f68cc113e26f1739e'

/** Schema #1 display name for {@link ARCHIVE_ANCHOR_SCHEMA_DEF}. */
export const ARCHIVE_ANCHOR_SCHEMA_NAME = 'seedprotocol.archiveAnchor'

/**
 * Schema of a user's encryption key registration (ADR 0033): the account attests its key id, the
 * key format, its three public keys, the binding key's signature that the key belongs to this
 * account on this chain, and the Arweave transaction of its keystore manifest. No refUID.
 * Revocable, zero resolver, like {@link VERSION_SCHEMA_DEF}.
 */
export const ENCRYPTION_KEY_SCHEMA_DEF =
  'bytes32 key_id,string suite,bytes recipient_key,bytes tag_key,bytes binding_key,bytes binding_signature,bytes32 keystore_tx'

/** UID of {@link ENCRYPTION_KEY_SCHEMA_DEF}, the same on every chain. */
export const ENCRYPTION_KEY_SCHEMA_UID =
  '0x45d5d330ae470f98abdd75dce77f388017d6765d49a0b6cbaf3de113433670e6'

/** Schema #1 display name for {@link ENCRYPTION_KEY_SCHEMA_DEF}. */
export const ENCRYPTION_KEY_SCHEMA_NAME = 'seedprotocol.encryptionKey'

/**
 * Schema of a license offer (ADR 0039): refUID is a Version of the Seed, attested by the Seed's
 * attester. `terms_hash` is `termsHash` from `@seedprotocol/licensing`, `legal_tx` the Arweave
 * transaction of the legal text or zero. The fields after `legal_tx` are for paid offers and are
 * zero until those are defined. Revocable, zero resolver, like {@link VERSION_SCHEMA_DEF}.
 */
export const LICENSE_OFFER_SCHEMA_DEF =
  'bytes32 terms_hash,string spdx,bytes32 legal_tx,uint256 price,address currency,address payee,uint64 duration,uint64 max_grants,bytes32 access_policy,address gate_hook'

/** UID of {@link LICENSE_OFFER_SCHEMA_DEF}, the same on every chain. */
export const LICENSE_OFFER_SCHEMA_UID =
  '0xb3b8472515f084c19f9ba31508034a1fc9870d240ca7a24a63171eefb25a3dce'

/** Schema #1 display name for {@link LICENSE_OFFER_SCHEMA_DEF}. */
export const LICENSE_OFFER_SCHEMA_NAME = 'seedprotocol.licenseOffer'

/**
 * Schema of an Inclusion half: a post in a publication, agreed by both sides. The post seed's
 * attester attests the author half, with `version` zero; the publication seed's attester attests
 * the owner half, naming the Version of the post it pins. The answering half's refUID is the half
 * it answers. Each half's recipient is the other side's seed attester. Revocable, zero resolver,
 * like {@link VERSION_SCHEMA_DEF}.
 */
export const INCLUSION_SCHEMA_DEF = 'bytes32 publication,bytes32 post,bytes32 version'

/** UID of {@link INCLUSION_SCHEMA_DEF}, the same on every chain. */
export const INCLUSION_SCHEMA_UID =
  '0xdd4e2a8d82fe9c59c2689e1db140eb4495266ffe92f26fed5584be1946735f9e'

/** Schema #1 display name for {@link INCLUSION_SCHEMA_DEF}. */
export const INCLUSION_SCHEMA_NAME = 'seedprotocol.inclusion'

/**
 * Schema of a Staff half: an identity named in a publication, agreed by both sides. The
 * publication seed's attester asks with the owner half (refUID zero); the identity seed's attester
 * answers with the person half, whose refUID is the owner half. Each half's recipient is the other
 * side's seed attester. Revocable, zero resolver, like {@link VERSION_SCHEMA_DEF}.
 */
export const STAFF_SCHEMA_DEF = 'bytes32 publication,bytes32 identity'

/** UID of {@link STAFF_SCHEMA_DEF}, the same on every chain. */
export const STAFF_SCHEMA_UID =
  '0x6948399be475f129d27e04ffcbb486132ed980fd2b6bcf2214b61d22e89b4d77'

/** Schema #1 display name for {@link STAFF_SCHEMA_DEF}. */
export const STAFF_SCHEMA_NAME = 'seedprotocol.staff'

/**
 * Schema of a claim Ask: the stand-in seed's attester asks someone to claim it. refUID is the
 * stand-in; `key` is the address of a one-off key whose private half travels only in the link the
 * owner sends. Recipient zero. Revocable, zero resolver, like {@link VERSION_SCHEMA_DEF}.
 */
export const CLAIM_ASK_SCHEMA_DEF = 'address key'

/** UID of {@link CLAIM_ASK_SCHEMA_DEF}, the same on every chain. */
export const CLAIM_ASK_SCHEMA_UID =
  '0x9b3ddfd94a95a67b43233b8114b13573b0d638cdb0288c292902074061173582'

/** Schema #1 display name for {@link CLAIM_ASK_SCHEMA_DEF}. */
export const CLAIM_ASK_SCHEMA_NAME = 'seedprotocol.claimAsk'

/**
 * Schema of a Claim: the attester of `identity` claims a stand-in. refUID is the Ask it answers,
 * with `key_signature` the Ask key's signature over `claimKeyDigest`; or the stand-in itself when
 * the stand-in's attester claims it for an identity of their own, with an empty `key_signature`.
 * Recipient is the stand-in's attester. Revocable, zero resolver, like {@link VERSION_SCHEMA_DEF}.
 */
export const CLAIM_SCHEMA_DEF = 'bytes32 identity,bytes key_signature'

/** UID of {@link CLAIM_SCHEMA_DEF}, the same on every chain. */
export const CLAIM_SCHEMA_UID =
  '0x218d6d61615ba16768af213d56ddd52fb9ab5118ed5ce40f9af10cf93848d6fa'

/** Schema #1 display name for {@link CLAIM_SCHEMA_DEF}. */
export const CLAIM_SCHEMA_NAME = 'seedprotocol.claim'
