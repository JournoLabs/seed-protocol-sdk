import { ZERO_ADDRESS } from '@seedprotocol/eas'
import { fromPromise } from 'xstate'
import type { PublishMachineContext } from '../../../types'
import {
  resolvePublishPayloadValues,
  type IItem,
} from '@seedprotocol/sdk'
import type { PublishUpload } from '../../../types'
import { persistSeedUidFromPublishResult, persistSeedUidSafely } from './persistSeedUid'
import {
  recordDirectAttestation,
  type DirectAttestationStep,
  type DirectAttestationTarget,
} from './recordDirectAttestation'
import { recordRelatedSeedUid } from './recordMultiPublishReceipt'
import { recordedLicenseOfferUid } from './recordedLicenseOffer'
import { sendAttested, waitForAttemptReceipt } from './sendAttested'
import { waitForItem } from './utils'
import { verifyAttestations } from '../helpers/verifyAttestations'
import { AttestationVerificationError, ManagedAccountPublishError } from '../../../errors'
import {
  findPropertiesToUpdateTargetingEarlierRequest,
  normalizePublishRequest,
  toBytesHex,
  toHex32,
  type NormalizedPublishRequest,
} from './publishRequestNormalize'
import { getBlobStore } from '~/blobStore'
import { enqueueArweaveL1FinalizeJobsFromPublishContext } from '../../arweaveL1Finalize/enqueue'
import { assertPublishFits } from '~/helpers/publishSize'
import { resolvePublishWallet } from '~/helpers/resolvePublishWallet'
import { walletForAttestation } from '../helpers/attestingWallet'
import {
  prepareEasAttest,
  prepareEasMultiAttest,
  encodeBytes32,
  ZERO_BYTES32,
  type MultiAttestationRequest,
} from '~/helpers/easDirect'
import type { ArweaveTransactionInfo } from '../../../types'
import debug from 'debug'

const logger = debug('seedProtocol:services:publish:createAttestationsDirectToEas')

type RawAttestation = {
  data?: Array<{ data?: unknown }> | { data?: unknown }
  _rawListIdsForResolve?: string[]
  _unresolvedValue?: string
  _easDataType?: string
  _schemaDef?: string
}

const isListAttestation = (att: RawAttestation | undefined): boolean =>
  Array.isArray(att?._rawListIdsForResolve) ||
  att?._easDataType === 'bytes32[]' ||
  (typeof att?._schemaDef === 'string' && att._schemaDef.startsWith('bytes32[]'))

const hasUnresolvedRef = (att: RawAttestation | undefined): boolean =>
  (Array.isArray(att?._rawListIdsForResolve) && att._rawListIdsForResolve.length > 0) ||
  !!att?._unresolvedValue

/**
 * Re-encodes the attestations of `rawReq` (the getPublishPayload request) whose relation/list value
 * names seeds by localId once every one has a uid in `resolvedUids` (resolvePublishPayloadValues: a
 * list keeps its slot order, published members their uid), writing the result into `request`.
 */
async function applyResolvedRefs(
  rawReq: { listOfAttestations?: RawAttestation[] } | undefined,
  request: NormalizedRequest,
  resolvedUids: Record<string, string>,
): Promise<void> {
  const rawAtts = rawReq?.listOfAttestations ?? []
  if (!rawAtts.some(hasUnresolvedRef)) return
  const [resolved] = (await resolvePublishPayloadValues([rawReq] as any, resolvedUids)) as unknown as Array<{
    listOfAttestations: RawAttestation[]
  }>
  rawAtts.forEach((raw, j) => {
    const out = resolved?.listOfAttestations?.[j]
    if (!hasUnresolvedRef(raw) || !out || hasUnresolvedRef(out)) return
    const outData = Array.isArray(out.data) ? out.data[0]?.data : out.data?.data
    const target = request.listOfAttestations[j]?.data?.[0]
    if (target && outData != null) target.data = toBytesHex(outData)
  })
}

type PublishInput = { input: { context: PublishMachineContext; event: unknown } }

type NormalizedRequest = Omit<NormalizedPublishRequest, 'listOfAttestations'> & {
  listOfAttestations: Array<
    NormalizedPublishRequest['listOfAttestations'][number] & {
      /** A List (bytes32[]) attestation: filled by resolving its slots, never by propertiesToUpdate. */
      _isList?: boolean
    }
  >
}

type CreateAttestationsDirectToEasResult = {
  easPayload: unknown
  publishedBatch: PublishMachineContext['publishedBatch']
}

export const createAttestationsDirectToEas = fromPromise(
  async ({ input: { context }, signal }: PublishInput & { signal: AbortSignal }): Promise<CreateAttestationsDirectToEasResult> => {
    // Items this actor loads itself (a restored publish record carries the item as plain data)
    const loaded: IItem<any>[] = []
    try {
      // Sends only as the run's address (#89): with no such wallet nothing is sent.
      const wallet = await walletForAttestation(context, signal)
      return await executeCreateAttestationsDirectToEas(wallet ? { ...context, wallet, account: wallet } : context, loaded)
    } finally {
      for (const item of loaded) item.unload()
    }
  },
)

async function executeCreateAttestationsDirectToEas(
  context: PublishMachineContext,
  loaded: IItem<any>[],
): Promise<CreateAttestationsDirectToEasResult> {
    const { address } = context
    const arweaveTransactions = context.arweaveTransactions ?? []
    const publishUploads = context.publishUploads ?? []
    let { item } = context

    if (!address || typeof address !== 'string' || !address.trim()) {
      throw new Error('No wallet address for publish. Connect a wallet and try again.')
    }

    if (!item?.seedLocalId) {
      throw new Error(
        'Attestation recovery failed: Item data is missing. Delete this publish record and try a full publish from the beginning.',
      )
    }
    const waitForItemUsed = typeof item.getPublishUploads !== 'function'
    if (waitForItemUsed) {
      item = await waitForItem(item.seedLocalId)
      loaded.push(item)
    }

    const txCount = arweaveTransactions.length
    const uploadCount = publishUploads.length
    if (txCount !== uploadCount) {
      throw new Error(
        'Attestation recovery failed: Arweave transaction data is missing or incomplete. Delete this publish record and try a full publish from the beginning.',
      )
    }

    const publishWallet = resolvePublishWallet(context)
    const txSender = publishWallet.txSender

    const uploadDataWithTxIds: Array<PublishUpload & { txId: string }> = arweaveTransactions.map(
      (arweaveTransaction: ArweaveTransactionInfo, i: number) => {
        const tx = arweaveTransaction.transaction as { id?: string }
        const txId = tx?.id
        if (!txId || typeof txId !== 'string') {
          throw new Error(
            'Attestation recovery failed: Arweave transaction data did not survive restore. Delete this publish record and try a full publish from the beginning.',
          )
        }
        const upload = publishUploads[i] as PublishUpload | undefined
        if (!upload) throw new Error('Publish upload index mismatch')
        return { ...upload, txId }
      },
    )

    await getBlobStore().assertStored(uploadDataWithTxIds.map((u) => u.txId))

    const requestData = await (
      item.getPublishPayload as (
        uploads: typeof uploadDataWithTxIds,
        opts?: { publishMode?: 'patch' | 'new_version' },
      ) => ReturnType<typeof item.getPublishPayload>
    )(uploadDataWithTxIds, { publishMode: context.publishMode ?? 'patch' })
    const reqs = Array.isArray(requestData) ? requestData : [requestData]

    const normalizedRequests: NormalizedRequest[] = reqs.map((req) => {
      const normalized = normalizePublishRequest(req)
      const rawAttestations = (req as { listOfAttestations?: RawAttestation[] }).listOfAttestations
      return {
        ...normalized,
        listOfAttestations: normalized.listOfAttestations.map((att, j) =>
          isListAttestation(rawAttestations?.[j]) ? { ...att, _isList: true } : att,
        ),
      }
    })

    // Requests are attested in order, each before the next: an update aimed at an earlier request
    // would never reach it (the relation stays unlinked). Fail before any attestation is sent.
    const backwards = findPropertiesToUpdateTargetingEarlierRequest(normalizedRequests)
    if (backwards) {
      const { requestIndex, targetIndex, requestLocalId, targetLocalId, propertySchemaUid } = backwards
      throw new ManagedAccountPublishError(
        `Direct EAS publish from ${address} can't fill a reference backwards: ` +
          `request ${requestIndex} (${requestLocalId}) updates property ${propertySchemaUid} of request ${targetIndex} ` +
          `(${targetLocalId}), which is attested before it; nothing was sent.`,
        'PUBLISH_PREFLIGHT_FAILED',
        address,
      )
    }

    // Each request's properties go in one transaction, and its seed and version in their own.
    for (const request of normalizedRequests) assertPublishFits(address, [request], { newPairs: false })

    const byLocalId = new Map(normalizedRequests.map((r) => [r.localId, r]))
    const placeholderData = {
      recipient: ZERO_ADDRESS as `0x${string}`,
      expirationTime: BigInt(0),
      revocable: true,
      refUID: ZERO_BYTES32,
      data: ZERO_BYTES32 as `0x${string}`,
      value: BigInt(0),
    }
    for (const req of normalizedRequests) {
      for (const pu of req.propertiesToUpdate ?? []) {
        const targetId = pu.publishLocalId
        const schemaUid = toHex32(pu.propertySchemaUid)
        if (!targetId || !schemaUid) continue
        const targetReq = byLocalId.get(targetId)
        if (!targetReq?.listOfAttestations) continue
        const att = targetReq.listOfAttestations.find(
          (a) => toHex32(a?.schema)?.toLowerCase() === schemaUid?.toLowerCase(),
        )
        if (!att || att._isList) continue
        if (!Array.isArray(att.data) || att.data.length === 0) {
          att.data = [{ ...placeholderData, refUID: ZERO_BYTES32 }]
        }
      }
    }

    let lastAttestationMs = Date.now()
    // The Seed's newest offer, when it has the same terms, is reported and not sent again.
    let licenseOfferUid = context.licenseOffer
      ? await recordedLicenseOfferUid({ seedLocalId: item.seedLocalId, offer: context.licenseOffer, attester: txSender.address })
      : undefined
    const batchExtraUids: string[] = []
    /** Seed attestations this publish created, by request localId, with their attestation time. */
    const createdSeeds = new Map<string, { seedUid: string; attestationMs: number }>()
    /** Seed uid of every request with one so far, by localId: what relation/list refs resolve to. */
    const resolvedUids: Record<string, string> = {}
    for (const r of normalizedRequests) {
      if (r.localId && r.seedUid !== ZERO_BYTES32) resolvedUids[r.localId] = r.seedUid
    }

    const itemWithPersist = item as {
      seedUid?: string
      seedLocalId?: string
      persistSeedUid?: (publisher?: string, attestationCreatedAtMs?: number) => Promise<void>
    }
    // The seed row holds the uid by now; this brings the loaded item up to date.
    const persistCreatedSeed = async (seedLocalId: string, seedUid: string, attestationMs: number) => {
      if (seedLocalId === item.seedLocalId) {
        itemWithPersist.seedUid = seedUid
        await persistSeedUidSafely(itemWithPersist, address, attestationMs)
      } else {
        await recordRelatedSeedUid({ seedLocalId, seedUid, publisherAddress: address, attestationCreatedAtMs: attestationMs })
      }
    }

    /** Reconcile found this attempt not landed: its transaction goes again under its nonce key. */
    let resumeAttemptId = context.resumeAttemptId

    /** Sends one transaction of the publish and records it, each behind its attempt. */
    const attest = async (
      step: DirectAttestationStep,
      target: DirectAttestationTarget,
      tx: Parameters<typeof txSender.sendTransaction>[0],
    ) => {
      const { attemptId, transactionHash } = await sendAttested({
        publishRunId: context.publishRunId,
        seedLocalId: item.seedLocalId,
        requests: [target],
        sender: txSender,
        attester: txSender.address,
        step,
        send: (nonceKey, onNonceKeyIgnored) =>
          txSender.sendTransaction(nonceKey === undefined ? tx : { ...tx, nonceKey, onNonceKeyIgnored }),
        ...(resumeAttemptId ? { resumeAttemptId } : {}),
      })
      resumeAttemptId = undefined
      const receipt = await waitForAttemptReceipt(attemptId, transactionHash)
      return recordDirectAttestation({ step, target, receipt, attester: txSender.address, publisher: address, attemptId })
    }

    for (let i = 0; i < normalizedRequests.length; i++) {
      const request = normalizedRequests[i]!
      let newSeedUid = request.seedUid
      let newVersionUid = request.versionUid

      if (newSeedUid === ZERO_BYTES32) {
        const attestTx = prepareEasAttest({
          schema: request.seedSchemaUid as `0x${string}`,
          data: {
            refUID: ZERO_BYTES32,
            data: encodeBytes32(request.seedSchemaUid as `0x${string}`),
            revocable: request.seedIsRevocable,
          },
        })
        const recorded = await attest('seed', { localId: request.localId }, attestTx)
        lastAttestationMs = recorded.attestationMs
        const seedUidFromReceipt = recorded.uids[0] as `0x${string}`
        newSeedUid = seedUidFromReceipt
        request.seedUid = seedUidFromReceipt
        if (request.localId) {
          createdSeeds.set(request.localId, { seedUid: seedUidFromReceipt, attestationMs: lastAttestationMs })
          resolvedUids[request.localId] = seedUidFromReceipt
          await persistCreatedSeed(request.localId, seedUidFromReceipt, lastAttestationMs)
        }
        batchExtraUids.push(seedUidFromReceipt)
        logger('created Seed attestation', newSeedUid)
      } else if (newSeedUid !== ZERO_BYTES32) {
        batchExtraUids.push(newSeedUid)
      }

      if (newSeedUid !== ZERO_BYTES32 && newVersionUid === ZERO_BYTES32) {
        const attestTx = prepareEasAttest({
          schema: request.versionSchemaUid as `0x${string}`,
          data: {
            refUID: newSeedUid as `0x${string}`,
            data: encodeBytes32(request.versionSchemaUid as `0x${string}`),
            revocable: true,
          },
        })
        const recorded = await attest(
          'version',
          { localId: request.localId, ...(request.versionLocalId ? { versionLocalId: request.versionLocalId } : {}) },
          attestTx,
        )
        lastAttestationMs = recorded.attestationMs
        const versionUidFromReceipt = recorded.uids[0] as `0x${string}`
        newVersionUid = versionUidFromReceipt
        request.versionUid = versionUidFromReceipt
        batchExtraUids.push(versionUidFromReceipt)
        logger('created Version attestation', newVersionUid)
      } else if (newVersionUid !== ZERO_BYTES32) {
        batchExtraUids.push(newVersionUid)
      }

      for (const att of request.listOfAttestations) {
        for (const d of att.data) {
          d.refUID = newVersionUid
        }
      }

      // Relation and list values that name a seed of this publish by localId get its uid: requests
      // come referenced-first, so those seeds exist.
      await applyResolvedRefs(reqs[i], request, resolvedUids)

      for (const pu of request.propertiesToUpdate ?? []) {
        const targetReq = byLocalId.get(pu.publishLocalId)
        if (!targetReq?.listOfAttestations) continue
        const schemaUid = toHex32(pu.propertySchemaUid)
        const att = targetReq.listOfAttestations.find(
          (a) => toHex32(a?.schema)?.toLowerCase() === schemaUid?.toLowerCase(),
        )
        // A list is re-encoded whole from its resolved slots (applyResolvedRefs).
        if (!att?.data?.[0] || att._isList) continue
        att.data[0].data = encodeBytes32(newSeedUid as `0x${string}`)
      }

      const multiRequests: MultiAttestationRequest[] = request.listOfAttestations.map((att) => ({
        schema: att.schema as `0x${string}`,
        data: att.data.map((d) => ({
          recipient: (d.recipient ?? ZERO_ADDRESS) as `0x${string}`,
          expirationTime: d.expirationTime ?? 0n,
          revocable: d.revocable ?? true,
          refUID: (d.refUID ?? ZERO_BYTES32) as `0x${string}`,
          data: (d.data ?? '0x') as `0x${string}`,
          value: d.value ?? 0n,
        })),
      }))

      // The offer goes with the root's properties, on its Version (ADR 0039).
      const withOffer = !!context.licenseOffer && !licenseOfferUid && request.localId === item.seedLocalId
      if (withOffer) {
        const { licenseOfferAttestation } = await import('../../licenseOffer')
        const { _licenseOffer: _, ...offer } = licenseOfferAttestation(context.licenseOffer!, newVersionUid as `0x${string}`)
        multiRequests.push(offer)
      }

      if (multiRequests.length > 0) {
        const multiTx = prepareEasMultiAttest(multiRequests)
        // Relation and list values are recorded as the seed uids they attested (resolvedUids: the
        // seeds created so far).
        const recorded = await attest(
          'properties',
          {
            localId: request.localId,
            versionUid: newVersionUid,
            resolvedSeedUids: { ...resolvedUids },
            properties: request.listOfAttestations.map(({ _propertyName, _metadataLocalId, _attestedValue }) => ({
              ...(_propertyName !== undefined ? { _propertyName } : {}),
              ...(_metadataLocalId !== undefined ? { _metadataLocalId } : {}),
              ...(_attestedValue !== undefined ? { _attestedValue } : {}),
            })),
            ...(withOffer ? { licenseOffer: true } : {}),
          },
          multiTx,
        )
        lastAttestationMs = recorded.attestationMs
        if (recorded.licenseOfferUid) licenseOfferUid = recorded.licenseOfferUid
        logger('created property attestations for request', i)
        batchExtraUids.push(...recorded.uids)
      }
    }

    // The publishing item gets its own request's seed (requests are not ordered root-first: a
    // related item can be request [0]); every related item records the seed created for it.
    // Seeds created above were recorded as they were attested. An item whose seed already existed
    // still gets its seed uid set and persisted here.
    persistSeedUidFromPublishResult(itemWithPersist, normalizedRequests)
    const rootRequest =
      normalizedRequests.find((r) => r.localId === item.seedLocalId) ?? normalizedRequests[0]
    if (
      rootRequest?.seedUid &&
      rootRequest.seedUid !== ZERO_BYTES32 &&
      !(item.seedLocalId && createdSeeds.has(item.seedLocalId))
    ) {
      const rootSeedMs = createdSeeds.get(rootRequest.localId)?.attestationMs ?? lastAttestationMs
      await persistSeedUidSafely(itemWithPersist, address, rootSeedMs)
    }

    try {
      await verifyAttestations({ normalizedRequests, item })
    } catch (err) {
      if (err instanceof AttestationVerificationError) {
        throw err
      }
      logger('verifyAttestations failed (non-verification error):', err)
      throw err
    }

    logger('direct EAS publish complete')

    void enqueueArweaveL1FinalizeJobsFromPublishContext(context)

    try {
      // The item's co-publish rows and those of the related drafts published with it.
      const { clearHtmlEmbeddedImageCoPublishRows } = await import('@seedprotocol/sdk')
      const published = new Set<string>([item.seedLocalId])
      for (const r of normalizedRequests) if (r?.localId) published.add(r.localId)
      for (const seedLocalId of published) await clearHtmlEmbeddedImageCoPublishRows(seedLocalId)
    } catch {
      /* best-effort cleanup */
    }

    const { collectPublishedBatch } = await import('../../publishedBy/collectBatchUids')
    const rootReq = rootRequest
    const publishedBatch = rootReq?.seedUid
      ? collectPublishedBatch({
          seedUid: String(rootReq.seedUid),
          versionUid: rootReq.versionUid ? String(rootReq.versionUid) : undefined,
          extraUids: batchExtraUids,
          licenseOfferUid,
        })
      : null

    return { easPayload: requestData, publishedBatch }
}
