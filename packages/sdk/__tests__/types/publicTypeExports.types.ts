/**
 * Compile-time check that the types named in public signatures are importable from the entry;
 * never executed. Checked by `tsc -p packages/sdk/tsconfig.typetests.json`.
 */
import { resolveBlobSource, type ResolvedBlob, type UploadedPropertyOptions } from '@/index'

export const options: UploadedPropertyOptions = { private: true }
export const resolved: ResolvedBlob | undefined = resolveBlobSource('ipfs://x')
