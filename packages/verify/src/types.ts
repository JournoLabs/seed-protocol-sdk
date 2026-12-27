import type { QueryModels } from '@seedprotocol/eas/lite'

/** `not_checked`: the check could not run, for example because an EAS, RPC or gateway request failed. */
export type CheckStatus = 'passed' | 'failed' | 'not_checked'

export type ItemStatus = CheckStatus | 'unattested' | 'omitted'

export type VerifyItem = { key: string; status: ItemStatus; detail?: string; uid?: string }

export type VerifyCheck = { status: CheckStatus; detail: string; items?: VerifyItem[] }

export type CurrencyCheck = VerifyCheck & { latestVersionUid?: string; changed?: string[] }

/** The result of each check. It has no overall verdict. */
export type SeedVerification = {
  seedUid: string
  versionUid: string
  chainId: number
  /**
   * Unix seconds: the `asOf` given, else the last attestation or revocation on the Version; 0 when
   * it wasn't given and the Version couldn't be read.
   */
  asOf: number
  attester?: string
  attestations: VerifyCheck
  values: VerifyCheck
  storage: VerifyCheck
  currency: CurrencyCheck
  revocation: VerifyCheck
  /** By record or receipt key. */
  related: Record<string, SeedVerification>
}

export type VerifyOptions = {
  chainId?: number
  easEndpoint?: string
  rpcUrl?: string
  /** Read from, and trusted in links. Default: the default gateways of `@seedprotocol/arweave`. */
  gateways?: readonly string[]
  fetch?: typeof globalThis.fetch
  signal?: AbortSignal
}

export type VerifySeedOptions = VerifyOptions & {
  /** Unix seconds: when the record was read. Without it the record is checked against the latest state. */
  asOf?: number
  /** By record key: the body shown for a stored field, before sanitizing. It replaces the record's value. */
  bodies?: Readonly<Record<string, string | Uint8Array>>
  /** The models registered with query, so List relations are matched under the same keys. */
  models?: QueryModels
  /**
   * The base URLs the app re-hosted Arweave links in Html onto (origin and optional path prefix),
   * besides `gateways`. A link moved to any other host counts as a change.
   */
  linkBases?: readonly string[]
}
