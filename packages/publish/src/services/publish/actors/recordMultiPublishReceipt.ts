import { Item, recordPublishRequests } from '@seedprotocol/sdk'
import debug from 'debug'
import { getPublishConfig } from '~/config'
import { attestationMsFromReceipt } from '../helpers/receiptAttestationMs'
import {
  attributeMultiPublishReceipt,
  partAttestationUids,
  type MultiPublishRequestLike,
  type RequestAttestations,
} from './multiPublishReceipt'
import { persistSeedUidSafely } from './persistSeedUid'
import { toHex32 } from './publishRequestNormalize'
import { ZERO_BYTES32 } from './utils'

const logger = debug('seedProtocol:services:publish:actors:recordMultiPublishReceipt')

type ReceiptLike = {
  blockNumber?: bigint
  logs?: Array<{ address?: string; data?: string; topics?: unknown[] }>
}

const isZero = (uid: string | undefined): boolean => !uid || toHex32(uid) === ZERO_BYTES32
const nonZero = (uid: string | undefined): string | undefined => (isZero(uid) ? undefined : toHex32(uid))

/**
 * Records locally what one multiPublish transaction attested, for every request in it (the item
 * being published and the related items published with it), each matched to its own events, in one
 * database transaction (recordPublishRequests): the Seed and Version attestations it created and
 * its property attestation uids. A request that carried a version uid (a patch publish) created no
 * version: the executor's SeedPublished still reports that existing version, which must not be
 * recorded as a new one.
 *
 * Throwing leaves nothing recorded, and calling this again with the same receipt and requests is
 * safe, so a failed record is repeated from the receipt rather than by sending again.
 *
 * Loaded related items then take their seed uids; the item being published, `rootSeedLocalId`, is
 * left to the caller. Returns the requests with the seed and version uids this transaction created
 * filled in.
 */
export async function recordMultiPublishReceipt<R extends MultiPublishRequestLike>(params: {
  receipt: ReceiptLike
  /** The normalized requests, in the order they were sent. */
  requests: R[]
  rootSeedLocalId: string | undefined
  publisherAddress: string
  /** The account that attested. Other accounts' `Attested` events in the receipt are not this publish. */
  attester: string
  /** Seed uids (by local id) created by earlier transactions of the same publish (sequential). */
  resolvedSeedUids?: Record<string, string>
  /** The publish attempt this transaction belongs to, ended with the record. */
  attemptId?: string
}): Promise<{ requests: R[]; attributed: RequestAttestations[] }> {
  const { receipt, requests, rootSeedLocalId, publisherAddress, attester, attemptId } = params
  const { easContractAddress } = getPublishConfig()
  const attributed = attributeMultiPublishReceipt({
    receipt,
    requests,
    easContractAddress,
    attester,
  })
  const attMs = await attestationMsFromReceipt(receipt)

  // The seed uid of every seed a relation/list slot of these requests can name by local id: those
  // created by earlier transactions of this publish, and those of this transaction (not yet
  // recorded on their seed rows, which happens below).
  const resolvedSeedUids: Record<string, string> = { ...(params.resolvedSeedUids ?? {}) }
  for (let i = 0; i < requests.length; i++) {
    const req = requests[i]!
    const seedUid = nonZero(req.seedUid) ?? nonZero(attributed[i]!.seedUid)
    if (req.localId && seedUid) resolvedSeedUids[req.localId] = seedUid
  }

  // The properties are recorded against the version they attested under: the request's own version
  // uid (a patch publish), or the version this transaction created for it. Relation and list values
  // are recorded as the seed uids they attested.
  await recordPublishRequests(
    requests.flatMap((req, i) => {
      const { propertyPairs, seedUid, versionUid } = attributed[i]!
      if (!req.localId) return []
      const createdSeed = isZero(req.seedUid) && !isZero(seedUid)
      const createdVersion = isZero(req.versionUid) && !isZero(versionUid)
      return [
        {
          ...(createdSeed && {
            seed: {
              seedLocalId: req.localId,
              seedUid: seedUid!,
              schemaUid: req.seedSchemaUid,
              publisher: publisherAddress,
              attestationCreatedAt: attMs,
            },
          }),
          ...(createdVersion && {
            version: {
              seedLocalId: req.localId,
              versionUid: toHex32(versionUid),
              ...(req.versionLocalId ? { versionLocalId: req.versionLocalId } : {}),
              publisher: publisherAddress,
              attestationCreatedAt: attMs,
            },
          }),
          ...(propertyPairs.length > 0 && {
            properties: {
              seedLocalId: req.localId,
              attestationCreatedAtMs: attMs ?? null,
              versionUid: nonZero(req.versionUid) ?? nonZero(versionUid) ?? null,
              pairs: propertyPairs,
              resolvedSeedUids,
              publisher: publisherAddress,
            },
          }),
        },
      ]
    }),
    attemptId ? { attemptId, attestationUids: partAttestationUids(requests, attributed) } : undefined,
  )

  for (let i = 0; i < requests.length; i++) {
    const req = requests[i]!
    const seedUid = attributed[i]!.seedUid
    if (!req.localId || req.localId === rootSeedLocalId || !isZero(req.seedUid) || isZero(seedUid)) {
      continue
    }
    await recordRelatedSeedUid({
      seedLocalId: req.localId,
      seedUid: seedUid!,
      publisherAddress,
      attestationCreatedAtMs: attMs,
    })
  }

  return {
    attributed,
    requests: requests.map((req, i) => {
      const { seedUid, versionUid } = attributed[i]!
      return {
        ...req,
        ...(isZero(req.seedUid) && !isZero(seedUid) ? { seedUid } : {}),
        ...(isZero(req.versionUid) && !isZero(versionUid) ? { versionUid } : {}),
      }
    }),
  }
}

/**
 * Gives a related item (one published together with the item being published) the seed uid of the
 * Seed attestation created for it, once the row holds it. Best-effort: only a loaded item's state
 * depends on it.
 */
export async function recordRelatedSeedUid(params: {
  seedLocalId: string
  seedUid: string
  publisherAddress: string
  attestationCreatedAtMs?: number
}): Promise<void> {
  const { seedLocalId, seedUid, publisherAddress, attestationCreatedAtMs } = params
  try {
    const related = await Item.find({ seedLocalId, hold: true } as Parameters<typeof Item.find>[0])
    if (!related) {
      logger('related item %s not found; its seed uid is not recorded', seedLocalId)
      return
    }
    try {
      ;(related as { seedUid?: string }).seedUid = seedUid
      await persistSeedUidSafely(related, publisherAddress, attestationCreatedAtMs)
    } finally {
      related.unload()
    }
  } catch (err) {
    logger('recording seed uid of related item %s failed: %O', seedLocalId, err)
  }
}
