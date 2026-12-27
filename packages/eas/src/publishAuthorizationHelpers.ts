import { keccak256Hex } from './keccak.js'
import { asBytes32, asString, asUint64, decodedFields, type DecodedField } from './decodedFields.js'
import { checksumAddress } from './utils.js'

/** EAS schema definition for ManagedAccount publish-automation grants (revocable). */
export const PUBLISH_AUTHORIZATION_SCHEMA_DEF =
  'address identity,address sessionKey,address app,string scopes,uint64 grantedAt,uint64 expiresAt,bytes32 permissionsHash'

/** Schema #1 display name for {@link PUBLISH_AUTHORIZATION_SCHEMA_DEF}. */
export const PUBLISH_AUTHORIZATION_SCHEMA_NAME = 'seedprotocol.publishAuthorization'

/** Fixed v1 scopes string. */
export const PUBLISH_AUTHORIZATION_SCOPES = 'publish,revoke'

/** Default EAS expiration when grant has no expiresAt (90 days from grantedAt). */
export const PUBLISH_AUTHORIZATION_DEFAULT_EXPIRATION_SECS = 90 * 24 * 60 * 60

export type PublishAuthorizationDecoded = {
  identity: string
  sessionKey: string
  app: string
  scopes: string
  grantedAt: number
  expiresAt: number
  permissionsHash: `0x${string}`
}

export type PublishAuthorizationAssessStatus =
  | 'valid'
  | 'revoked'
  | 'expired'
  | 'scope_mismatch'
  | 'unknown'

export type PublishAuthorizationAssessResult = {
  status: PublishAuthorizationAssessStatus
  warnings: string[]
}

function normalizeAddress(addr: string): string {
  const trimmed = addr.trim()
  try {
    return checksumAddress(trimmed).toLowerCase()
  } catch {
    return trimmed.toLowerCase()
  }
}

/**
 * Decode PublishAuthorization fields from EAS `decodedDataJson` or a JSON array of named fields.
 */
export function decodePublishAuthorizationData(
  data: string | DecodedField[],
): PublishAuthorizationDecoded {
  const fields = decodedFields(data)

  return {
    identity: normalizeAddress(asString(fields.get('identity'))),
    sessionKey: normalizeAddress(asString(fields.get('sessionKey'))),
    app: normalizeAddress(asString(fields.get('app'))),
    scopes: asString(fields.get('scopes')),
    grantedAt: asUint64(fields.get('grantedAt')),
    expiresAt: asUint64(fields.get('expiresAt')),
    permissionsHash: asBytes32(fields.get('permissionsHash')),
  }
}

/**
 * Pure validity assessment for a decoded publish-authorization attestation.
 */
export function assessPublishAuthorization(params: {
  decoded: PublishAuthorizationDecoded
  /** EAS on-chain expirationTime (unix seconds), when known. */
  expirationTime?: number | null
  /** EAS `revoked`. A revoked grant is `'revoked'` whatever its expiry. */
  revoked?: boolean | null
  now?: number
  /** When set, scopes must equal this string (default: publish,revoke). */
  expectedScopes?: string
}): PublishAuthorizationAssessResult {
  if (params.revoked) {
    return { status: 'revoked', warnings: [] }
  }

  const nowSec = Math.floor((params.now ?? Date.now()) / 1000)
  const warnings: string[] = []
  const expectedScopes = params.expectedScopes ?? PUBLISH_AUTHORIZATION_SCOPES

  const easExp = params.expirationTime
  const grantExp = params.decoded.expiresAt
  const expiredByEas = typeof easExp === 'number' && easExp > 0 && nowSec >= easExp
  const expiredByGrant = grantExp > 0 && nowSec >= grantExp
  if (expiredByEas || expiredByGrant) {
    return { status: 'expired', warnings }
  }

  if (params.decoded.scopes.trim() !== expectedScopes.trim()) {
    warnings.push(`Unexpected scopes "${params.decoded.scopes}"; expected "${expectedScopes}"`)
    return { status: 'scope_mismatch', warnings }
  }

  if (!params.decoded.identity || !params.decoded.sessionKey) {
    warnings.push('Missing identity or sessionKey')
    return { status: 'unknown', warnings }
  }

  return { status: 'valid', warnings }
}

/** Re-export keccak helper used by tests / fingerprinting (permissions hash lives in publish). */
export function hashPublishAuthorizationMaterial(material: string): `0x${string}` {
  return ('0x' + keccak256Hex(new TextEncoder().encode(material))) as `0x${string}`
}
