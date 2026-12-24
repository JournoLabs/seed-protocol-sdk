import {
  PUBLISH_AUTHORIZATION_DEFAULT_EXPIRATION_SECS,
  PUBLISH_AUTHORIZATION_SCHEMA_DEF,
  PUBLISH_AUTHORIZATION_SCHEMA_NAME,
  PUBLISH_AUTHORIZATION_SCOPES,
  assessPublishAuthorization,
  decodePublishAuthorizationData,
  getPublishAuthorizationFromEas,
  type PublishAuthorizationAssessResult,
  type PublishAuthorizationDecoded,
  encodeEasData,
  seedSchemaUid,
  ZERO_BYTES32,
} from '@seedprotocol/eas'
import { prepareEasMultiRevoke } from '~/helpers/easDirect'
import { attestRecord, ensureSchema, senderOf } from '~/helpers/easRecords'
import { waitForPublishReceipt } from '~/helpers/chainClient'
import type { PublishWallet, SeedTxSender } from '~/helpers/seedSigner'
import { normalizeBytes32Hex, isValidEasAttestationUid } from '@seedprotocol/eas'
import {
  buildAutomationSessionKeyPermissions,
  hashAutomationSessionKeyPermissions,
  PUBLISH_AUTOMATION_SCOPES,
} from '~/helpers/automationSessionKeyPermissions'

export {
  PUBLISH_AUTHORIZATION_SCHEMA_DEF,
  PUBLISH_AUTHORIZATION_SCHEMA_NAME,
  PUBLISH_AUTHORIZATION_SCOPES,
} from '@seedprotocol/eas'

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

async function sendAndWait(
  txSender: SeedTxSender,
  tx: Parameters<SeedTxSender['sendTransaction']>[0],
) {
  const result = await txSender.sendTransaction(tx)
  return waitForPublishReceipt(result.transactionHash)
}

function assertAddress(label: string, addr: string): `0x${string}` {
  const t = addr.trim()
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) {
    throw new Error(`@seedprotocol/publish: ${label} must be a valid address`)
  }
  return t as `0x${string}`
}

/** Deterministic on-chain schema UID for {@link PUBLISH_AUTHORIZATION_SCHEMA_DEF}. */
export function getPublishAuthorizationSchemaUid(): `0x${string}` {
  return seedSchemaUid(PUBLISH_AUTHORIZATION_SCHEMA_DEF)
}

/**
 * Registers the PublishAuthorization EAS schema (if missing) and creates a Schema #1 name attestation.
 */
export async function ensurePublishAuthorizationSchema(
  account: PublishWallet | SeedTxSender,
): Promise<`0x${string}`> {
  return ensureSchema(account, PUBLISH_AUTHORIZATION_SCHEMA_DEF, getPublishAuthorizationSchemaUid(), PUBLISH_AUTHORIZATION_SCHEMA_NAME, 'ensurePublishAuthorizationSchema')
}

export function encodePublishAuthorizationAttestationData(params: {
  identity: string
  sessionKey: string
  app: string
  scopes: string
  grantedAt: number
  expiresAt: number
  permissionsHash: string
}): `0x${string}` {
  const encodedData = encodeEasData(PUBLISH_AUTHORIZATION_SCHEMA_DEF, [
    { name: 'identity', value: params.identity as `0x${string}`, type: 'address' },
    { name: 'sessionKey', value: params.sessionKey as `0x${string}`, type: 'address' },
    { name: 'app', value: params.app as `0x${string}`, type: 'address' },
    { name: 'scopes', value: params.scopes, type: 'string' },
    { name: 'grantedAt', value: params.grantedAt, type: 'uint64' },
    { name: 'expiresAt', value: params.expiresAt, type: 'uint64' },
    {
      name: 'permissionsHash',
      value: normalizeBytes32Hex(params.permissionsHash) as `0x${string}`,
      type: 'bytes32',
    },
  ])
  return encodedData as `0x${string}`
}

export type AttestPublishAuthorizationParams = {
  /** The ManagedAccount (identity) wallet, which becomes the EAS attester. Any other sender throws. */
  wallet: PublishWallet | SeedTxSender
  identity: string
  sessionKey: string
  /** Optional app label address; defaults to zero address. */
  app?: string
  scopes?: string
  grantedAt?: number
  expiresAt?: number
  permissionsHash?: string
  ensureSchema?: boolean
  /** Override EAS expirationTime (unix seconds). */
  expirationTime?: number
}

export type AttestPublishAuthorizationResult = {
  uid: `0x${string}`
  schemaUid: `0x${string}`
  permissionsHash: `0x${string}`
  grantedAt: number
  expiresAt: number
  expirationTime: number
}

/**
 * ManagedAccount attests a PublishAuthorization grant (recipient = session key).
 */
export async function attestPublishAuthorization(
  params: AttestPublishAuthorizationParams,
): Promise<AttestPublishAuthorizationResult> {
  const sender = senderOf(params.wallet, 'attestPublishAuthorization')
  const identity = assertAddress('identity', params.identity)
  if (sender.address.toLowerCase() !== identity.toLowerCase()) {
    throw new Error(
      `@seedprotocol/publish: attestPublishAuthorization must be sent by the identity (${identity}), not ${sender.address}`,
    )
  }
  const sessionKey = assertAddress('sessionKey', params.sessionKey)
  const app = params.app?.trim()
    ? assertAddress('app', params.app)
    : (ZERO_ADDRESS as `0x${string}`)

  const grantedAt = params.grantedAt ?? Math.floor(Date.now() / 1000)
  const expiresAt =
    typeof params.expiresAt === 'number' && params.expiresAt > 0
      ? Math.trunc(params.expiresAt)
      : 0
  const scopes = params.scopes ?? PUBLISH_AUTHORIZATION_SCOPES

  const permissionsHash = normalizeBytes32Hex(
    params.permissionsHash ??
      hashAutomationSessionKeyPermissions(
        buildAutomationSessionKeyPermissions({
          expiresAt: expiresAt > 0 ? expiresAt : undefined,
        }),
        scopes === PUBLISH_AUTHORIZATION_SCOPES ? PUBLISH_AUTOMATION_SCOPES : scopes,
      ),
  ) as `0x${string}`

  if (permissionsHash === ZERO_BYTES32) {
    throw new Error(
      '@seedprotocol/publish: attestPublishAuthorization requires a non-zero permissionsHash',
    )
  }

  const expirationTime =
    typeof params.expirationTime === 'number' && params.expirationTime > 0
      ? params.expirationTime
      : expiresAt > 0
        ? expiresAt
        : grantedAt + PUBLISH_AUTHORIZATION_DEFAULT_EXPIRATION_SECS

  // Register the schema only once the inputs are known good, so a bad call spends no gas.
  const schemaUid =
    params.ensureSchema === false
      ? getPublishAuthorizationSchemaUid()
      : await ensurePublishAuthorizationSchema(params.wallet)

  const data = encodePublishAuthorizationAttestationData({
    identity,
    sessionKey,
    app,
    scopes,
    grantedAt,
    expiresAt,
    permissionsHash,
  })

  const uid = await attestRecord(sender, schemaUid, sessionKey, ZERO_BYTES32 as `0x${string}`, data, expirationTime)

  return {
    uid,
    schemaUid,
    permissionsHash,
    grantedAt,
    expiresAt,
    expirationTime,
  }
}

/**
 * Revoke a PublishAuthorization sidecar (must be signed by the original ManagedAccount attester).
 */
export async function revokePublishAuthorization(params: {
  wallet: PublishWallet | SeedTxSender
  uid: string
  schemaUid?: string
}): Promise<void> {
  const sender = senderOf(params.wallet, 'revokePublishAuthorization')
  const schemaUid = (params.schemaUid ?? getPublishAuthorizationSchemaUid()) as `0x${string}`
  const uid = normalizeBytes32Hex(params.uid) as `0x${string}`
  if (!isValidEasAttestationUid(uid)) {
    throw new Error(
      '@seedprotocol/publish: revokePublishAuthorization requires a valid attestation uid',
    )
  }

  const tx = prepareEasMultiRevoke([
    {
      schema: schemaUid,
      data: [{ uid }],
    },
  ])
  const receipt = await sendAndWait(sender, tx)
  if (!receipt) {
    throw new Error('@seedprotocol/publish: revokePublishAuthorization failed — no receipt')
  }
}

/**
 * The uids of the live (unrevoked) PublishAuthorizations `identity` attested for `sessionKey` and
 * `app` (zero address when omitted), from the EAS indexer, which may trail the chain.
 */
export async function findLivePublishAuthorizationUids(params: {
  identity: string
  sessionKey: string
  app?: string
}): Promise<string[]> {
  const app = (params.app?.trim() || ZERO_ADDRESS).toLowerCase()
  const rows = await getPublishAuthorizationFromEas({
    identities: [params.identity],
    sessionKeys: [params.sessionKey],
    excludeRevoked: true,
  })
  return rows
    .filter((row) => {
      try {
        return decodePublishAuthorizationData(row.decodedDataJson ?? '[]').app.toLowerCase() === app
      } catch {
        return false
      }
    })
    .map((row) => row.id)
}

export type AssessPublishAuthorizationLiveResult = {
  uid: string
  decoded: PublishAuthorizationDecoded
  assess: PublishAuthorizationAssessResult
  expirationTime?: number | null
}

/**
 * Load a PublishAuthorization attestation by uid (via identity filter + client match) and assess.
 * Prefer filtering with {@link getPublishAuthorizationFromEas} when you know identity/sessionKey.
 */
export async function assessPublishAuthorizationLive(params: {
  uid: string
  identities: string[]
}): Promise<AssessPublishAuthorizationLiveResult | null> {
  const rows = await getPublishAuthorizationFromEas({
    identities: params.identities,
    excludeRevoked: false,
  })
  const row = rows.find((r) => r.id?.toLowerCase() === params.uid.toLowerCase())
  if (!row) return null
  const decoded = decodePublishAuthorizationData(row.decodedDataJson ?? '[]')
  const expirationTime =
    typeof row.expirationTime === 'number'
      ? row.expirationTime
      : typeof row.expirationTime === 'string'
        ? Number(row.expirationTime)
        : null
  return {
    uid: row.id,
    decoded,
    assess: assessPublishAuthorization({ decoded, expirationTime, revoked: row.revoked }),
    expirationTime,
  }
}
