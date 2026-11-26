import {
  isPublishWallet,
  type PublishWallet,
} from '~/helpers/seedSigner'

export const retryAttestations = ({
  context,
  event,
}: {
  context: {
    publishProcesses: Map<
      string,
      { send: (event: { type: string; account?: PublishWallet; wallet?: PublishWallet }) => void }
    >
  }
  event: unknown
}) => {
  const ev = event as { seedLocalId: string; account?: unknown }
  const { seedLocalId, account } = ev
  const publishProcess = context.publishProcesses.get(seedLocalId)
  if (!publishProcess) {
    console.warn(`Publish process with seedLocalId "${seedLocalId}" does not exist.`)
    return
  }
  // With no account the run keeps its wallet, and attests with the registered one only while that
  // publishes as the run's address (#89).
  const wallet = account != null && isPublishWallet(account) ? account : undefined
  if (account != null && !wallet) {
    console.warn(
      '[retryAttestations] account must be a PublishWallet. Use fromThirdwebAccount / fromEip1193Provider / fromEthersWallet.',
    )
  }
  publishProcess.send({ type: 'retry', account: wallet, wallet })
}
