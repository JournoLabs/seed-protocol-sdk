import { ethers } from 'ethers'
import type { CreatePublishOptions } from '../config'
import { isPublishWallet, isSeedSigner, type SeedSigner } from './seedSigner'

/** The signer in a `dataItemSigner` option, which may be a whole PublishWallet; undefined for anything else. */
export function coerceDataItemSigner(
  signer: CreatePublishOptions['dataItemSigner'],
): SeedSigner | ethers.Wallet | undefined {
  if (!signer) return undefined
  if (signer instanceof ethers.Wallet) return signer
  if (isPublishWallet(signer)) return signer.signer
  if (isSeedSigner(signer)) return signer
  return undefined
}
