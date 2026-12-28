export {
  initializeQueryPlatform,
  teardownQueryPlatform,
  isQueryPlatformInitialized,
  DEFAULT_ARWEAVE_HOST,
} from './bootstrap.js'
export type { InitializeQueryPlatformOptions } from './bootstrap.js'

export { assembleSeeds } from './assembleSeeds.js'
export { assembleSeedChangelog } from './assembleChangelog.js'
export {
  getSeed,
  getSeeds,
  getSeedAttestations,
  normalizeUidPrefix,
  normalizeAttesters,
  queryBySchema,
  queryBySchemaForMonth,
} from './api.js'
export type { GetSeedAttestationsOptions } from './api.js'
export { getInclusions, inclusionsForPosts, getStaff, mastheadsForIdentity, pendingFor } from './pairs.js'
export type { Inclusion, PostInclusion, PairReadOptions, PendingHalf, PendingForFilter } from './pairs.js'
export { getClaims, claimsByIdentity } from './claims.js'
export type { Claim } from './claims.js'

export {
  registerLocalQuerySource,
  clearLocalQuerySource,
  getRegisteredLocalQuerySource,
  hasLocalQuerySource,
  createRemoteQueryDataSource,
  getRemoteQueryDataSource,
  resolveQuerySource,
  normalizeSourceMode,
} from './source/index.js'
export type { QueryDataSource, ResolvedQuerySource, SeedListFilter, SeedListNames } from './source/index.js'
export type { SeedAttestations, SeedPropertyAttestation, SeedVersionAttestation } from './seedAttestations.js'
export { seedReceipt, seedReceipts } from './receipt.js'
export type { LeftOutField, SeedReceiptOptions, SeedReceiptRecord, SeedReceiptResult } from './receipt.js'
export { readSeedAtTime } from './seedAtTime.js'
export type { SeedAtTime } from './seedAtTime.js'
export { getLicense, getLicenseHistory } from './license.js'
export type { GetLicenseOptions, License } from './license.js'

export {
  buildFlatSnapshotFromProperties,
  diffVersionSnapshots,
  diffPropertyAttestations,
  applyChangelogFilters,
  decodePropertyAttestation,
} from './changelog.js'
export { changelogValuesEqual } from '@seedprotocol/eas/lite'

export type {
  SeedData,
  SeedRecord,
  AssembleOptions,
  RelationsMode,
  QuerySourceMode,
  GetSeedOptions,
  GetSeedResult,
  GetSeedsOptions,
  VersionPin,
  ChangelogInclude,
  ChangelogOptions,
  ChangelogReadOptions,
  ChangelogEntry,
  VersionChangelogEntry,
  PropertyChangelogEntry,
  QueryBySchemaOptions,
  QueryBySchemaResult,
  AttestationChange,
  AttestationLike,
} from './types.js'

export {
  getQueryCacheManager,
  resetQueryCacheManager,
  createQueryCacheManager,
  loadQueryCacheConfig,
  CacheManager,
  buildAssembleOptionsKey,
  toPathSegment,
} from './cache/index.js'
export type {
  CachedCollectionData,
  CachedItemData,
  PersistentCache,
  QueryCacheConfig,
  QueryCacheStats,
} from './cache/index.js'

export { getArweaveUrlForTransaction } from '@seedprotocol/arweave'

export {
  publicListRelationPropertyKey,
  stripListRelationStorageAliasesForPublicKey,
  tryCoerceJsonStringArray,
} from './listRelationKey.js'

export { listRelationEasName, setQueryModels } from './queryModels.js'
export type { QueryModels } from './queryModels.js'

export {
  parseEasPropertyMetadata,
} from './parseEasPropertyMetadata.js'
export type {
  EasPropertyMetadata,
  ParseEasPropertyMetadataResult,
} from './parseEasPropertyMetadata.js'

export { parseEasRelationPropertyName } from './parseEasRelationPropertyName.js'
export type { ParsedEasRelationPropertyName } from './parseEasRelationPropertyName.js'

export {
  RICH_BODY_STORAGE_SCHEMAS,
  isRichBodyStorageSchema,
  richBodyModelPriority,
  getFieldStorageModels,
  getListElementStorageModels,
  setFieldStorageModel,
  setListElementStorageModels,
} from './fieldStorageModel.js'
export type {
  FieldStorageModels,
  ListElementStorageModels,
} from './fieldStorageModel.js'

export {
  enrichImageSeedClone,
} from './imageRelationEnrichment.js'

export {
  hydrateArweaveRichTextInItems,
  isArweaveTransactionGatewayUrl,
  resetArweaveBodyCache,
} from './hydrateArweaveRichText.js'
export type { HydrateStorageOptions } from './hydrateArweaveRichText.js'
