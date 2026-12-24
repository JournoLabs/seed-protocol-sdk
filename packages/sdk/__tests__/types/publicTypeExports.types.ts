/**
 * Compile-time check that the types named in public signatures are importable from the entry;
 * never executed. Checked by `tsc -p packages/sdk/tsconfig.typetests.json`.
 */
import {
  Schema,
  resolveBlobSource,
  updateModelProperties,
  type ResolvedBlob,
  type SchemaAllOptions,
  type SchemaModelUpdate,
  type SchemaPropertyUpdate,
  type UploadedPropertyOptions,
} from '@/index'

export const options: UploadedPropertyOptions = { private: true }
export const resolved: ResolvedBlob | undefined = resolveBlobSource('ipfs://x')

const allOptions: SchemaAllOptions = { includeAllVersions: true }
export const schemas = () => Schema.all(allOptions)

const propertyUpdates: SchemaPropertyUpdate[] = [{ modelName: 'Post', propertyName: 'title', updates: { required: true } }]
const modelUpdates: SchemaModelUpdate[] = [{ oldName: 'Post', newName: 'Article' }]
export const updated = () => updateModelProperties('Blog', propertyUpdates, modelUpdates)
