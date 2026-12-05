import { findRecordedPublishAttempts, type PublishAttemptType } from '@seedprotocol/sdk'
import { getItemVersionsFromEas, getLicenseOffersFromEas, LICENSE_OFFER_SCHEMA_UID } from '@seedprotocol/eas'
import type { Hex } from 'viem'
import { getPublishConfig } from '~/config'
import { easAbi } from '~/helpers/abi/eas'
import { getPublishPublicClient, waitForPublishReceipt } from '~/helpers/chainClient'
import { getAttestedUidsFromReceipt } from '~/helpers/easDirect'
import { encodeLicenseOfferData, type LicenseOfferInput } from '../../licenseOffer'

/** Whether the attempt's transaction carried the license offer of `seedLocalId`. */
function carriesOffer(attempt: PublishAttemptType, seedLocalId: string): boolean {
  const requests = JSON.parse(attempt.requests) as Array<{
    localId?: string
    licenseOffer?: boolean
    listOfAttestations?: Array<{ _licenseOffer?: boolean }>
  }>
  if (attempt.step === 'multiPublish') {
    return requests.some(
      (r) => r?.localId === seedLocalId && !!r.listOfAttestations?.some((a) => a?._licenseOffer === true),
    )
  }
  return attempt.step === 'properties' && requests[0]?.localId === seedLocalId && requests[0].licenseOffer === true
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

type OnChainAttestation = { uid: Hex; attester: Hex; time: bigint; revocationTime: bigint; refUID: Hex; data: Hex }

async function readAttestation(uid: string): Promise<OnChainAttestation> {
  return (await getPublishPublicClient().readContract({
    address: getPublishConfig().easContractAddress as Hex,
    abi: easAbi,
    functionName: 'getAttestation',
    args: [uid as Hex],
  })) as OnChainAttestation
}

/**
 * Whether EAS lists an offer from `attester` on the Seed, made after `recorded`, that changes the
 * license in force: one with other terms, or a revoked one. Offers come in time order, then by
 * uid, as `@seedprotocol/licensing`'s `licenseHistory` orders them. The indexer lists attestations
 * late, so an offer made seconds earlier can be missing. When the read fails it answers true:
 * sending a second offer with the same terms changes nothing a reader sees.
 */
async function laterOfferChangesLicense(recorded: OnChainAttestation, offer: LicenseOfferInput): Promise<boolean> {
  try {
    const version = await readAttestation(recorded.refUID)
    const versions = (await getItemVersionsFromEas({ seedUids: [version.refUID], excludeRevoked: false })).filter((v) =>
      sameAddress(v.attester, recorded.attester),
    )
    const offers = await getLicenseOffersFromEas({
      versionUids: [...new Set([recorded.refUID, ...versions.map((v) => v.id)])],
      attester: recorded.attester,
    })
    const time = Number(recorded.time)
    const uid = recorded.uid.toLowerCase()
    return offers.some((o) => {
      const other = o.uid.toLowerCase()
      const later = o.timeCreated > time || (o.timeCreated === time && other > uid)
      return later && (o.revocationTime > 0 || o.termsHash.toLowerCase() !== offer.termsHash.toLowerCase())
    })
  } catch (err) {
    console.warn('[@seedprotocol/publish] could not list the Seed\'s license offers; sending the offer again', err)
    return true
  }
}

/**
 * The license offer (ADR 0039) on `seedLocalId` that a publish would repeat: the newest offer
 * `attester` attested on the Seed, from any run, when it is live and has the same terms as `offer`.
 * The device's recorded attempts give the newest offer this device sent, which a crash can leave
 * ahead of a run's saved state; EAS gives its terms and revocation, and any later offer another
 * client made on the Seed. An offer on any Version counts for the whole Seed, so repeating the
 * newest one changes nothing a reader sees; a run that finds one doesn't send another. An offer
 * with other terms, a revoked one, or a later one from another client with other terms is a change
 * the new offer has to make.
 */
export async function recordedLicenseOfferUid({
  seedLocalId,
  offer,
  attester,
}: {
  seedLocalId: string
  offer: LicenseOfferInput
  attester: string
}): Promise<string | undefined> {
  const attempts = await findRecordedPublishAttempts([seedLocalId])
  const newest = attempts
    .reverse()
    .find((a) => !!a.txHash && sameAddress(a.attester, attester) && carriesOffer(a, seedLocalId))
  if (!newest) return undefined
  const receipt = await waitForPublishReceipt(newest.txHash as Hex)
  const uid = getAttestedUidsFromReceipt(receipt, getPublishConfig().easContractAddress, newest.attester).find(
    (a) => a.schemaUid.toLowerCase() === LICENSE_OFFER_SCHEMA_UID.toLowerCase(),
  )?.uid
  if (!uid) return undefined
  const onChain = await readAttestation(uid)
  const repeats =
    onChain.uid.toLowerCase() === uid.toLowerCase() &&
    sameAddress(onChain.attester, attester) &&
    onChain.revocationTime === 0n &&
    onChain.data.toLowerCase() === encodeLicenseOfferData(offer).toLowerCase()
  if (!repeats) return undefined
  return (await laterOfferChangesLicense(onChain, offer)) ? undefined : uid
}
