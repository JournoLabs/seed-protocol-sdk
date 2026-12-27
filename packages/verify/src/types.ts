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
  gateways?: readonly string[]
  fetch?: typeof globalThis.fetch
  signal?: AbortSignal
}

export type VerifySeedOptions = VerifyOptions & {
  asOf?: number
  bodies?: Readonly<Record<string, string | Uint8Array>>
  models?: QueryModels
}
