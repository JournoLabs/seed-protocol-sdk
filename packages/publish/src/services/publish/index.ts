import { setup, assign } from 'xstate'
import {
  ArweaveTransactionInfo,
  PublishMachineContext,
  PublishUpload,
}                                                                                            from '../../types'
import {
  createArweaveDataItems,
  createArweaveDataItemsPhase2,
  createAttestations,
  createAttestationsDirectToEas,
  reconcileAttestations,
  checkGiveUp,
  uploadViaBundler,
  type ReconcileResult,
  checking,
  authorizing,
  preparingHtmlEmbedded,
  rewritingHtmlEmbedded,
  revokeRetractedProperties,
} from './actors'
import { totalUploadedBytes, withFinishedUploads } from './helpers/uploadedItems'
import { giveUpWaitsMessage, type GiveUpCheck } from './actors/checkGiveUp'
import {
  PublishMachineStates,
} from '~/helpers/constants'
import { getConfigRef, getPublishConfig } from '~/config'
import { getPublishWallet } from '~/helpers/publishWalletRegistry'
import { AttestationRecordError } from '~/errors'


const {
  SUCCESS,
  FAILURE,
} = PublishMachineStates

/** Prefer context from `checking`; fall back to `useDirectEas` for restored snapshots without `attestationStrategy`. */
function attestationUsesDirectEas(context: Partial<PublishMachineContext>): boolean {
  const s = context.attestationStrategy
  if (s === 'directEas') return true
  if (s === 'multiPublish') return false
  return getPublishConfig().useDirectEas
}

/** Says why a giveUp left the run waiting. Runs before `giveUpFrom` is cleared. */
function warnGiveUpWaits({ context, event }: { context: Partial<PublishMachineContext>; event: unknown }): void {
  const { attemptId } = (event as { output: GiveUpCheck }).output
  const seedLocalId = String(context.item?.seedLocalId)
  console.warn(giveUpWaitsMessage(seedLocalId, attemptId, context.giveUpFrom ?? 'attestationFailureRecoverable'))
}

/** Extract error from event. Supports event.error (custom events like uploadError) and event.data (XState fromPromise invoke errors). */
function getErrorFromEvent(event: unknown): unknown {
  const e = event as { error?: unknown; data?: unknown }
  return e.error ?? e.data
}

export const publishMachine = setup({
  types : {
    context : {} as Partial<PublishMachineContext>,
    input   : {} as Partial<PublishMachineContext> | undefined,
  },
  actors : {
    createArweaveDataItems,
    createArweaveDataItemsPhase2,
    uploadViaBundler,
    createAttestations,
    createAttestationsDirectToEas,
    reconcileAttestations,
    checkGiveUp,
    checking,
    authorizing,
    preparingHtmlEmbedded,
    rewritingHtmlEmbedded,
    revokeRetractedProperties,
  },
  actions : {
    /** Log error; error/errorStep are assigned per transition. Supports both event.error (custom events) and event.data (XState fromPromise invoke errors). */
    handleError : ( { event, }, ) => {
      const err = getErrorFromEvent(event,)
      if (err != null) {
        console.error(err,)
      } else {
        console.error('Unknown error (full event):', event,)
      }
    },
    assignErrorCreatingArweaveDataItems : assign({
      error     : ( { event, }, ) => getErrorFromEvent(event,),
      errorStep : () => 'creatingArweaveDataItems',
    },),
    assignErrorPreparingHtmlEmbedded : assign({
      error     : ( { event, }, ) => getErrorFromEvent(event,),
      errorStep : () => 'preparingHtmlEmbedded',
    },),
    assignErrorRewritingHtmlEmbedded : assign({
      error     : ( { event, }, ) => getErrorFromEvent(event,),
      errorStep : () => 'rewritingHtmlEmbedded',
    },),
    assignErrorUploadingViaBundler : assign({
      error     : ( { event, }, ) => getErrorFromEvent(event,),
      errorStep : () => 'uploadingViaBundler',
    },),
    assignErrorCreatingArweaveDataItemsPhase2 : assign({
      error     : ( { event, }, ) => getErrorFromEvent(event,),
      errorStep : () => 'creatingArweaveDataItemsPhase2',
    },),
    assignErrorUploadingViaBundlerPhase2 : assign({
      error     : ( { event, }, ) => getErrorFromEvent(event,),
      errorStep : () => 'uploadingViaBundlerPhase2',
    },),
    assignErrorCreatingAttestations : assign({
      error     : ( { event, }, ) => getErrorFromEvent(event,),
      errorStep : () => 'creatingAttestations',
      unrecordedAttestation : ( { context, event, }, ) => {
        const err = getErrorFromEvent(event,)
        return err instanceof AttestationRecordError ? err.unrecorded : context.unrecordedAttestation
      },
    },),
    assignErrorCreatingAttestationsDirectToEas : assign({
      error     : ( { event, }, ) => getErrorFromEvent(event,),
      errorStep : () => 'creatingAttestationsDirectToEas',
    },),
    assignErrorRevokingRetractedProperties : assign({
      error     : ( { event, }, ) => getErrorFromEvent(event,),
      errorStep : () => 'revokingRetractedProperties',
    },),
    addFinishedUploads : assign({ uploadedItems : ( { context, }, ) => withFinishedUploads(context,) },),
    assignUploadedBytes : assign({ uploadedBytes : ( { context, }, ) => totalUploadedBytes(context.uploadedItems,) },),
    assignResumeAttemptId : assign({
      resumeAttemptId : ( { event, }, ) =>
        ((event as unknown as { output: Extract<ReconcileResult, { outcome: 'send' }> }).output).resumeAttemptId,
    },),
    // A retry with an account sends with it; one without keeps the run's wallet (#89).
    assignAccountFromRetry : assign(( { event, }, ) => {
      const ev = event as { wallet?: import('~/helpers/seedSigner').PublishWallet; account?: import('~/helpers/seedSigner').PublishWallet }
      const wallet = ev.wallet ?? ev.account
      if (!wallet) return {}
      return { wallet, account : wallet, walletFromRegistry : wallet === getPublishWallet() }
    },),
    assignErrorNotOwner : assign({
      error     : () => new Error('Item is read-only: you do not own this item. Only the publisher can publish.'),
      errorStep : () => 'checking',
    },),
    assignErrorValidationFailed : assign({
      error     : ( { event, }, ) => {
        const ev = event as { errors?: Array<{ field?: string; message: string }> }
        const errors = ev.errors ?? []
        const message = errors.length > 0
          ? `Validation failed (${errors.length} error${errors.length === 1 ? '' : 's'}):\n${errors.map((e) => e.message).join('\n')}`
          : 'Validation failed'
        const err = new Error(message) as Error & { validationErrors?: typeof errors }
        err.validationErrors = errors
        return err
      },
      errorStep : () => 'checking',
    },),
    assignErrorAuthorizing : assign({
      error     : ( { event, }, ) => getErrorFromEvent(event,),
      errorStep : () => 'authorizing',
    },),
    assignErrorCheckingFailed : assign({
      error : ({ event }) => {
        const ev = event as { error?: unknown }
        const e = ev.error
        return e instanceof Error ? e : new Error(String(e ?? 'Publish check failed'))
      },
      errorStep : () => 'checking',
    },),
  },

},).createMachine({
  id      : 'publish',
  initial : 'authorizing',
  context : ( { input, }, ) => input as PublishMachineContext,
  states  : {
    // Before checking: checking can already send transactions (EAS schema registration).
    authorizing : {
      invoke : {
        src     : 'authorizing',
        input   : ( { context } ) => ({ context } as { context: PublishMachineContext }),
        onDone  : {
          target  : 'checking',
          actions : assign({ publishAuthorization : ( { event } ) => event.output }),
        },
        onError : {
          target  : FAILURE,
          actions : ['assignErrorAuthorizing', 'handleError'],
        },
      },
    },
    checking : {
      on: {
        notOwner: {
          target: FAILURE,
          actions: ['assignErrorNotOwner', 'handleError'],
        },
        validationFailed: {
          target: FAILURE,
          actions: ['assignErrorValidationFailed', 'handleError'],
        },
        redundantPublishProcess: {
          target: 'stopping',
        },
        checkingFailed: {
          target: FAILURE,
          actions: ['assignErrorCheckingFailed', 'handleError'],
        },
        // An earlier part under the host's nonceKey may have landed: wait for reconcile to settle it.
        attestationOutcomeUnknown: {
          target: 'attestationOutcomeUnknown',
          actions: assign({
            error: ({ event }) => (event as { error?: unknown }).error,
            errorStep: () => 'checking',
          }),
        },
        validPublishProcess: {
          target: 'preparingHtmlEmbedded',
          actions: assign({
            attestationStrategy: ({ event }) =>
              (event as { attestationStrategy?: PublishMachineContext['attestationStrategy'] })
                .attestationStrategy,
            expectedPublishTransactions: ({ event }) =>
              (event as { expectedPublishTransactions?: number }).expectedPublishTransactions,
            partsSent: ({ event }) => (event as { partsSent?: number }).partsSent,
            expectedParts: ({ event }) => (event as { expectedParts?: number }).expectedParts,
          }),
        },
        skipArweave: [
          {
            // The event's strategy: the context gets it only from the branch taken here.
            guard: ({ context, event }) =>
              attestationUsesDirectEas({
                attestationStrategy:
                  (event as { attestationStrategy?: PublishMachineContext['attestationStrategy'] })
                    .attestationStrategy ?? context.attestationStrategy,
              }),
            target: 'creatingAttestationsDirectToEas',
            actions: ['assignUploadedBytes', assign({
              arweaveTransactions: () => [],
              publishUploads: () => [],
              attestationStrategy: ({ event }) =>
                (event as { attestationStrategy?: PublishMachineContext['attestationStrategy'] })
                  .attestationStrategy,
            })],
          },
          {
            target: 'creatingAttestations',
            actions: ['assignUploadedBytes', assign({
              arweaveTransactions: () => [],
              publishUploads: () => [],
              attestationStrategy: ({ event }) =>
                (event as { attestationStrategy?: PublishMachineContext['attestationStrategy'] })
                  .attestationStrategy,
              expectedPublishTransactions: ({ event }) =>
                (event as { expectedPublishTransactions?: number }).expectedPublishTransactions,
              partsSent: ({ event }) => (event as { partsSent?: number }).partsSent,
              expectedParts: ({ event }) => (event as { expectedParts?: number }).expectedParts,
            })],
          },
        ],
      },
      invoke : {
        src    : 'checking',
        input  : ( { context } ) => ({ context } as { context: PublishMachineContext }),
      },
    },
    preparingHtmlEmbedded: {
      invoke: {
        src: 'preparingHtmlEmbedded',
        input: ({ context }) => ({ context } as { context: PublishMachineContext }),
        onDone: {
          target: 'creatingArweaveDataItems',
          actions: assign({
            htmlEmbeddedDeferredHtmlSeedLocalIds: ({ event }) =>
              (event.output as { deferredHtmlSeedLocalIds: string[] }).deferredHtmlSeedLocalIds,
          }),
        },
        onError: {
          target: FAILURE,
          actions: ['assignErrorPreparingHtmlEmbedded', 'handleError'],
        },
      },
    },
    creatingArweaveDataItems : {
      invoke : {
        src    : 'createArweaveDataItems',
        input  : ( { context, event } ) => ({ context, event } as { context: PublishMachineContext; event: unknown }),
        onDone : {
          target  : 'uploadingViaBundler',
          actions : assign({
            arweaveTransactions : ( { event, }, ) => event.output.arweaveTransactions as ArweaveTransactionInfo[],
            publishUploads : ( { event, }, ) => event.output.publishUploads as PublishUpload[],
            uploadSizes : ( { event, }, ) => event.output.uploadSizes,
            signedDataItems : ( { event, }, ) => (event.output as { signedDataItems?: { id: string; raw: Uint8Array }[] }).signedDataItems,
            bundlerUploadNotNeeded : ( { event, }, ) => (event.output as { bundlerUploadNotNeeded?: boolean }).bundlerUploadNotNeeded === true,
          },),
        },
        onError : {
          target  : 'failure',
          actions : [ 'assignErrorCreatingArweaveDataItems', 'handleError', ],
        },
      },
    },
    uploadingViaBundler : {
      on : {
        uploadComplete : [
          {
            guard: (args) =>
              ((args.context?.htmlEmbeddedDeferredHtmlSeedLocalIds?.length ?? 0) > 0),
            target: 'rewritingHtmlEmbedded',
            actions: ['addFinishedUploads', assign({
              htmlEmbeddedPhase1PublishUploads: ({ context }) =>
                (context.publishUploads ?? []) as PublishUpload[],
              htmlEmbeddedPhase1ArweaveTransactions: ({ context }) =>
                (context.arweaveTransactions ?? []) as ArweaveTransactionInfo[],
              signedDataItems: () => undefined,
              arweaveUploadData: () => undefined,
            })],
          },
          {
            guard: ({ context }) => attestationUsesDirectEas(context),
            target: 'creatingAttestationsDirectToEas',
            actions: ['addFinishedUploads', 'assignUploadedBytes', assign({
              completionPercentage: 100,
              signedDataItems: () => undefined,
              arweaveUploadData: () => undefined,
            })],
          },
          {
            target: 'creatingAttestations',
            actions: ['addFinishedUploads', 'assignUploadedBytes', assign({
              completionPercentage: 100,
              signedDataItems: () => undefined,
              arweaveUploadData: () => undefined,
            })],
          },
        ],
        uploadError : {
          target  : 'failure',
          actions : [ 'assignErrorUploadingViaBundler', 'handleError', ],
        },
      },
      invoke : {
        src   : 'uploadViaBundler',
        input : ( { context } ) => ({ context }) as { context: PublishMachineContext },
      },
    },
    creatingArweaveDataItemsPhase2: {
      invoke: {
        src: 'createArweaveDataItemsPhase2',
        input: ({ context, event }) =>
          ({ context, event }) as { context: PublishMachineContext; event: unknown },
        onDone: {
          target: 'uploadingViaBundlerPhase2',
          actions: assign({
            arweaveTransactions: ({ event }) =>
              (event.output as { arweaveTransactions: ArweaveTransactionInfo[] }).arweaveTransactions,
            publishUploads: ({ event }) =>
              (event.output as { publishUploads: PublishUpload[] }).publishUploads,
            uploadSizes: ({ event }) => event.output.uploadSizes,
            signedDataItems: ({ event }) =>
              (event.output as { signedDataItems?: PublishMachineContext['signedDataItems'] })
                .signedDataItems,
            bundlerUploadNotNeeded: ({ event }) =>
              (event.output as { bundlerUploadNotNeeded?: boolean }).bundlerUploadNotNeeded === true,
            uploaderState: () => undefined,
            currentTransactionIndex: () => undefined,
          }),
        },
        onError: {
          target: FAILURE,
          actions: ['assignErrorCreatingArweaveDataItemsPhase2', 'handleError'],
        },
      },
    },
    uploadingViaBundlerPhase2: {
      on: {
        uploadComplete: [
          {
            guard: ({ context }) => attestationUsesDirectEas(context),
            target: 'creatingAttestationsDirectToEas',
            actions: ['addFinishedUploads', 'assignUploadedBytes', assign({
              completionPercentage: 100,
              signedDataItems: () => undefined,
              arweaveUploadData: () => undefined,
              publishUploads: ({ context }) =>
                [
                  ...((context.htmlEmbeddedPhase1PublishUploads ?? []) as PublishUpload[]),
                  ...((context.publishUploads ?? []) as PublishUpload[]),
                ],
              arweaveTransactions: ({ context }) =>
                [
                  ...((context.htmlEmbeddedPhase1ArweaveTransactions ?? []) as ArweaveTransactionInfo[]),
                  ...((context.arweaveTransactions ?? []) as ArweaveTransactionInfo[]),
                ],
            })],
          },
          {
            target: 'creatingAttestations',
            actions: ['addFinishedUploads', 'assignUploadedBytes', assign({
              completionPercentage: 100,
              signedDataItems: () => undefined,
              arweaveUploadData: () => undefined,
              publishUploads: ({ context }) =>
                [
                  ...((context.htmlEmbeddedPhase1PublishUploads ?? []) as PublishUpload[]),
                  ...((context.publishUploads ?? []) as PublishUpload[]),
                ],
              arweaveTransactions: ({ context }) =>
                [
                  ...((context.htmlEmbeddedPhase1ArweaveTransactions ?? []) as ArweaveTransactionInfo[]),
                  ...((context.arweaveTransactions ?? []) as ArweaveTransactionInfo[]),
                ],
            })],
          },
        ],
        uploadError: {
          target: FAILURE,
          actions: ['assignErrorUploadingViaBundlerPhase2', 'handleError'],
        },
      },
      invoke: {
        src: 'uploadViaBundler',
        input: ({ context }) => ({ context }) as { context: PublishMachineContext },
      },
    },
    rewritingHtmlEmbedded: {
      invoke: {
        src: 'rewritingHtmlEmbedded',
        input: ({ context }) => ({ context }) as { context: PublishMachineContext },
        onDone: {
          target: 'creatingArweaveDataItemsPhase2',
        },
        onError: {
          target: FAILURE,
          actions: ['assignErrorRewritingHtmlEmbedded', 'handleError'],
        },
      },
    },
    creatingAttestations : {
      on : {
        // createAttestations counts the publish's recorded parts as it starts and after each part.
        partsSent : {
          actions : assign(( { context, event } ) => {
            const { partsSent, done } = event as unknown as { partsSent: number; done: boolean }
            // Every part sent and the item not yet: the estimate was low, so one more at least.
            const expectedParts =
              done ? partsSent
              : context.expectedParts !== undefined && context.expectedParts <= partsSent ? partsSent + 1
              : context.expectedParts
            return { partsSent, expectedParts }
          }),
        },
      },
      invoke : {
        src    : 'createAttestations',
        input  : ( { context, event, self } ) =>
          ({ context, event, parent: self } as { context: PublishMachineContext; event: unknown; parent: typeof self }),
        onDone : {
          target : 'revokingRetractedProperties',
          actions : assign({
            easPayload : ( { event, }, ) => (event.output as { easPayload?: unknown })?.easPayload,
            publishedBatch : ( { event, }, ) =>
              (event.output as { publishedBatch?: PublishMachineContext['publishedBatch'] })
                ?.publishedBatch ?? null,
            unrecordedAttestation : () => undefined,
          },),
        },
        onError : {
          target  : 'attestationFailureRecoverable',
          actions : [ 'assignErrorCreatingAttestations', 'handleError', ],
        },
      },
    },
    attestationFailureRecoverable : {
      on : {
        retry : {
          target  : 'reconcilingAttestations',
          actions : [ 'assignAccountFromRetry', ],
        },
        giveUp : {
          target  : 'checkingGiveUp',
          actions : assign({ giveUpFrom : () => 'attestationFailureRecoverable' as const }),
        },
      },
    },
    // Every retry and restore passes through here: nothing sends until earlier attempts are settled.
    reconcilingAttestations : {
      invoke : {
        src    : 'reconcileAttestations',
        input  : ( { context } ) => ({ context } as { context: PublishMachineContext }),
        onDone : [
          {
            guard   : ( { event } ) => (event.output as ReconcileResult).outcome === 'unknown',
            target  : 'attestationOutcomeUnknown',
            actions : assign({
              error     : ( { event, }, ) => (event.output as Extract<ReconcileResult, { outcome: 'unknown' }>).error,
              errorStep : () => 'reconcilingAttestations',
            },),
          },
          {
            guard   : ( { event } ) => (event.output as ReconcileResult).outcome === 'record',
            target  : 'creatingAttestations',
            actions : assign({
              unrecordedAttestation : ( { event, }, ) =>
                (event.output as Extract<ReconcileResult, { outcome: 'record' }>).unrecorded,
            },),
          },
          {
            guard   : ( { context } ) => attestationUsesDirectEas(context) && !context.unrecordedAttestation,
            target  : 'creatingAttestationsDirectToEas',
            actions : 'assignResumeAttemptId',
          },
          {
            target  : 'creatingAttestations',
            actions : 'assignResumeAttemptId',
          },
        ],
        onError : {
          target  : 'attestationFailureRecoverable',
          actions : [ 'assignErrorCreatingAttestations', 'handleError', ],
        },
      },
    },
    attestationOutcomeUnknown : {
      on : {
        retry : {
          target  : 'reconcilingAttestations',
          actions : [ 'assignAccountFromRetry', ],
        },
        giveUp : {
          target  : 'checkingGiveUp',
          actions : assign({ giveUpFrom : () => 'attestationOutcomeUnknown' as const }),
        },
      },
    },
    creatingAttestationsDirectToEas : {
      invoke : {
        src    : 'createAttestationsDirectToEas',
        input  : ( { context, event } ) => ({ context, event } as { context: PublishMachineContext; event: unknown }),
        onDone : {
          target : 'revokingRetractedProperties',
          actions : assign({
            easPayload : ( { event, }, ) => (event.output as { easPayload?: unknown })?.easPayload,
            publishedBatch : ( { event, }, ) =>
              (event.output as { publishedBatch?: PublishMachineContext['publishedBatch'] })
                ?.publishedBatch ?? null,
          },),
        },
        onError : {
          target  : 'attestationFailureRecoverableDirectToEas',
          actions : [ 'assignErrorCreatingAttestationsDirectToEas', 'handleError', ],
        },
      },
    },
    attestationFailureRecoverableDirectToEas : {
      on : {
        retry : {
          target  : 'reconcilingAttestations',
          actions : [ 'assignAccountFromRetry', ],
        },
        giveUp : {
          target  : 'checkingGiveUp',
          actions : assign({ giveUpFrom : () => 'attestationFailureRecoverableDirectToEas' as const }),
        },
      },
    },
    // giveUp ends the run only once no attempt is open: one that may still land must not be hidden.
    checkingGiveUp : {
      invoke : {
        src     : 'checkGiveUp',
        input   : ( { context } ) => ({ seedLocalId : context.item?.seedLocalId as string }),
        onDone  : [
          {
            guard  : ( { event } ) => !(event.output as { open: boolean }).open,
            target : FAILURE,
          },
          {
            guard   : ( { context } ) => context.giveUpFrom === 'attestationFailureRecoverable',
            target  : 'attestationFailureRecoverable',
            actions : [ warnGiveUpWaits, assign({ giveUpFrom : () => undefined }) ],
          },
          {
            guard   : ( { context } ) => context.giveUpFrom === 'attestationFailureRecoverableDirectToEas',
            target  : 'attestationFailureRecoverableDirectToEas',
            actions : [ warnGiveUpWaits, assign({ giveUpFrom : () => undefined }) ],
          },
          {
            guard   : ( { context } ) => context.giveUpFrom === 'attestationOutcomeUnknown',
            target  : 'attestationOutcomeUnknown',
            actions : [ warnGiveUpWaits, assign({ giveUpFrom : () => undefined }) ],
          },
          // A snapshot saved without giveUpFrom still lands in a state that takes retry.
          { target : 'attestationFailureRecoverable', actions : warnGiveUpWaits },
        ],
        onError : [
          {
            guard   : ( { context } ) => context.giveUpFrom === 'attestationFailureRecoverable',
            target  : 'attestationFailureRecoverable',
            actions : assign({ giveUpFrom : () => undefined }),
          },
          {
            guard   : ( { context } ) => context.giveUpFrom === 'attestationFailureRecoverableDirectToEas',
            target  : 'attestationFailureRecoverableDirectToEas',
            actions : assign({ giveUpFrom : () => undefined }),
          },
          {
            guard   : ( { context } ) => context.giveUpFrom === 'attestationOutcomeUnknown',
            target  : 'attestationOutcomeUnknown',
            actions : assign({ giveUpFrom : () => undefined }),
          },
          // A snapshot saved without giveUpFrom still lands in a state that takes retry.
          { target : 'attestationFailureRecoverable' },
        ],
      },
    },
    // ADR 0021: retracted properties revoke their attestations once the rest is attested
    revokingRetractedProperties : {
      invoke : {
        src     : 'revokeRetractedProperties',
        input   : ( { context } ) => ({ context } as { context: PublishMachineContext }),
        // A run an older version saved past its uploads has no total: it finishes with an unknown one.
        onDone  : {
          target  : SUCCESS,
          actions : assign({ uploadedBytes : ( { context } ) => context.uploadedBytes ?? null }),
        },
        onError : {
          target  : 'retractionFailureRecoverable',
          actions : [ 'assignErrorRevokingRetractedProperties', 'handleError', ],
        },
      },
    },
    retractionFailureRecoverable : {
      on : {
        retry : {
          target  : 'revokingRetractedProperties',
          actions : [ 'assignAccountFromRetry', ],
        },
      },
    },
    stopping: {
      entry: ( { context }: { context: Partial<PublishMachineContext> } ) => {
        console.log(`Actor for ${context.item?.seedLocalId} stopped`,)
      },
      type: 'final',
    },
    [SUCCESS] : {
      entry: ({ context }: { context: Partial<PublishMachineContext> }) => {
        const batch = context.publishedBatch
        // A restored run's context holds no functions (it was saved as JSON): it calls the config's.
        const onPublished = context.onPublished ?? getConfigRef()?.onPublished
        if (!onPublished || !batch?.seedUid) return
        const seedLocalId = context.item?.seedLocalId
        if (!seedLocalId) return
        void Promise.resolve(
          onPublished({
            seedLocalId,
            seedUid: batch.seedUid,
            versionUid: batch.versionUid,
            attestationUids: batch.attestationUids,
          }),
        ).catch((err) => {
          console.warn('[publish] onPublished callback failed:', err)
        })
      },
      type : 'final',
    },
    [FAILURE] : {
      entry: () => {
      },
      type : 'final',
    },
  },
})

