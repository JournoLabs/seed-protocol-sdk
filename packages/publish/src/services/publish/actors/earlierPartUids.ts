import { findRecordedPublishParts } from '@seedprotocol/sdk'
import debug from 'debug'
import { waitForPublishReceipt } from '~/helpers/chainClient'
import { getPublishConfig } from '~/config'
import { recordedPublishParts } from '~/helpers/nonceKeyParts'
import type { PublishMachineContext } from '~/types'
import { attributeMultiPublishReceipt, partAttestationUids, type MultiPublishRequestLike } from './multiPublishReceipt'

const logger = debug('seedProtocol:services:publish:actors:earlierPartUids')

type RecordedPartRow = Awaited<ReturnType<typeof findRecordedPublishParts>>[number]

/** Fields a stored request holds as bigints, which an attempt row keeps as decimal strings. */
const BIGINT_REQUEST_FIELDS = new Set(['expirationTime', 'value', 'elementIndex'])

/**
 * The uids one recorded part attested: those its row stored, else (a row recorded before
 * `attestation_uids` existed) those read from the part's receipt by `tx_hash`, matched to the
 * requests the row kept. Empty when neither is available; a failed receipt read also logs a
 * warning, since `onPublished` then lists fewer uids than the publish attested.
 */
async function recordedPartUids(row: RecordedPartRow): Promise<string[]> {
  try {
    if (row.attestationUids) {
      try {
        return JSON.parse(row.attestationUids) as string[]
      } catch (err) {
        logger('stored uids of part %s are unreadable, reading its receipt: %O', row.id, err)
      }
    }
    if (!row.txHash) return []
    const receipt = await waitForPublishReceipt(row.txHash as `0x${string}`)
    const requests = JSON.parse(row.requests, (key, v) =>
      BIGINT_REQUEST_FIELDS.has(key) && typeof v === 'string' ? BigInt(v) : v,
    ) as MultiPublishRequestLike[]
    const attributed = attributeMultiPublishReceipt({
      receipt,
      requests,
      easContractAddress: getPublishConfig().easContractAddress,
      attester: row.attester,
    })
    return partAttestationUids(requests, attributed)
  } catch (err) {
    logger('reading the uids of part %s from its receipt failed: %O', row.id, err)
    console.warn(
      `[@seedprotocol/publish] Reading the receipt of publish part ${row.id} (tx ${row.txHash ?? 'unknown'}) failed, ` +
        'so the attestation uids of that part are missing from onPublished. The part is on chain.',
      err,
    )
    return []
  }
}

/**
 * The uids of the parts of this publish recorded before this try, oldest first, so `onPublished`
 * lists every part of a split publish and not only the ones the finishing try sent: the parts run
 * `publishRunId` and the parked runs it replaced recorded, and with a host `nonceKey` the item's parts recorded under it by any run
 * (one that was stopped or replaced, in this process or an earlier one). `thisTry` names this try's
 * own attempts, which the caller reads from the receipts it holds.
 */
export async function earlierPartUids(
  context: Pick<PublishMachineContext, 'publishRunId' | 'replacedRunIds' | 'nonceKey'> & { item?: { seedLocalId?: string } },
  thisTry: ReadonlySet<string>,
): Promise<string[]> {
  const rows = await recordedPublishParts(context)
  const uids: string[] = []
  for (const row of rows) {
    if (thisTry.has(row.id)) continue
    uids.push(...(await recordedPartUids(row)))
  }
  return uids
}
