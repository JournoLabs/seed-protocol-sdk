import { ActorRefFrom, createActor, SnapshotFrom, waitFor } from 'xstate'
import { Static } from '@sinclair/typebox'
import { ModelPropertyDataTypes, TProperty, normalizeDataType } from '@/Schema'
import { modelPropertyMachine, ModelPropertyMachineContext } from './service/modelPropertyMachine'
import { StorageType } from '@/types'
import type { CreateWaitOptions } from '@/types'
import { BaseFileManager, generateId } from '@/helpers'
import { BaseDb } from '@/db/Db/BaseDb'
import { getModelPropertiesData } from '@/db/read/getModelPropertiesData'
import { resolveModelRecord } from '@/db/read/resolveModelRecord'
import { saveDefinition } from '@/db/write/saveDefinition'
import { modelPropertiesToObject } from '@/helpers/model'
import { Model } from '@/Model/Model'
import { Schema } from '@/Schema/Schema'
import { properties as propertiesTable, models as modelsTable } from '@/seedSchema/ModelSchema'
import { schemas } from '@/seedSchema/SchemaSchema'
import { getSchemaNameFromModel } from './service/actors/saveToSchema'
import { modelSchemas } from '@/seedSchema/ModelSchemaSchema'
import { and, eq, inArray } from 'drizzle-orm'
import { createReactiveProxy } from '@/helpers/reactiveProxy'
import { isActorStopped } from '@/helpers/entity/entityCommon'
import { EntityCache, evictionLog } from '@/helpers/entity/entityCache'
import {
  DEFAULT_READY_TIMEOUT_MS,
  destroyEntity,
  EntityUnloadedError,
  entityStatus,
  evictEntities,
  holdChild,
  isEntityTornDown,
  onEntityTeardown,
  releaseEntity,
  runEntityLoad,
  waitForEntityReady,
} from '@/helpers/entity/entityLifecycle'
import { addCachedPropertyRefresher } from '@/helpers/cachedPropertyRefresh'
import { addModelRenameFollower, type ModelRename } from '@/helpers/entity/modelRenames'
import {
  definitionOnlyFields,
  getPropertyDefinition,
  persistDefinitionFields,
  propertyDefinitionFromRow,
} from '@/helpers/propertyDefinition'
import debug from 'debug'

const logger = debug('seedSdk:modelProperty:ModelProperty')

/** Property objects createById built from a row: their rules are already stored, nothing to persist. */
const definitionsReadFromRow = new WeakSet<object>()

type ModelPropertyService = ActorRefFrom<typeof modelPropertyMachine>
type ModelPropertySnapshot = SnapshotFrom<typeof modelPropertyMachine>

// Define the property keys from TProperty
const TPropertyKeys = [
  'id',
  'name',
  'dataType',
  'ref',
  'modelId',
  'refModelId',
  'refValueType',
  'storageType',
  'localStorageDir',
  'filenameSuffix',
  'modelName',
  'refModelName',
] as const

export class ModelProperty {
  /**
   * Cached under its id (schemaFileId) and `modelName:name` (ADR 0014). Stays cached with no holds
   * until it is destroyed or evicted (`unloadUnheld: false`), as Schema and Model do.
   */
  static readonly cache = new EntityCache<ModelProperty>({ unloadUnheld: false })

  // Pending writes tracking
  private static pendingWrites = new Map<string, {
    propertyFileId: string
    modelId: number
    status: 'pending' | 'writing' | 'success' | 'error'
    timestamp: number
  }>()
  
  protected readonly _service: ModelPropertyService

  /** The property's schemaFileId (its id in schema files). */
  id?: string
  name?: string
  dataType?: ModelPropertyDataTypes
  ref?: string
  modelId?: number
  modelName?: string
  refModelId?: number
  refModelName?: string
  refValueType?: ModelPropertyDataTypes
  storageType?: StorageType
  localStorageDir?: string
  filenameSuffix?: string

  /** evictionLog.now() at construction: lookups started for this instance don't outlive an eviction. */
  private readonly _since = evictionLog.now()

  /** Settles once the original values (to tell edits from the schema file's) are in the context. */
  private readonly _originalValuesLoaded: Promise<void>

  constructor(property: Static<typeof TProperty>) {
    // id is now the schemaFileId (string), _dbId is the database integer ID
    // Preserve _propertyFileId if it exists in the property object (from getPropertySchema)
    // Convert null to undefined for optional fields (TypeBox validation expects undefined, not null)
    const serviceInput: ModelPropertyMachineContext = {
      ...property,
      _propertyFileId: (property as any)._propertyFileId || property.id,
      refValueType: property.refValueType ?? undefined,
      refModelId: property.refModelId ?? undefined,
      ref: property.ref ?? undefined,
      refModelName: property.refModelName ?? undefined,
    }

    this._service = createActor(modelPropertyMachine, {
      input: serviceInput,
    })

    this._service.start()

    // Initialize original values from the input property
    this._originalValuesLoaded = this._initializeOriginalValues(property)

    // Note: Property getters/setters are now handled by the Proxy in create()
  }

  /**
   * Send from fire-and-forget async work (DB lookups started in the constructor), which can finish
   * after the instance was unloaded or evicted with its schema.
   */
  private _sendIfRunning(event: Parameters<ModelPropertyService['send']>[0]): void {
    if (isActorStopped(this._service)) return
    this._service.send(event)
  }

  /**
   * Initialize original values and schema name for tracking changes
   * This is called asynchronously after construction
   * If the property was loaded from the database and differs from the schema file,
   * it will be marked as edited.
   */
  private _initializeOriginalValues(property: Static<typeof TProperty>): Promise<void> {
    // Resolve refModelId if ref/refModelName is provided but refModelId is missing
    const refModelName = property.refModelName || property.ref
    if (refModelName && !property.refModelId) {
      // Resolve refModelId asynchronously and update context
      this._resolveRefModelId(refModelName, property).then((refModelId) => {
        if (refModelId) {
          // Update the context with the resolved refModelId
          this._sendIfRunning({
            type: 'updateContext',
            refModelId,
          })
        }
      }).catch(() => {
        // Ignore errors - model might not exist yet
      })
    }

    // Get schema name from model asynchronously (fire-and-forget)
    if (property.modelName) {
      this._setSchemaName(property).catch(() => {
        // If we can't get schema name, that's okay - it will be set later if needed
      })
    }

    // Get schema file values to use as "original" values
    // This allows us to detect if the property was edited (DB value differs from schema file)
    return this._getSchemaFileValues(property).then((schemaFileValues) => {
      // Use schema file values as original (not the current property values)
      // This way, if current values differ from schema file, _isEdited will be true
      const originalValues: Partial<Static<typeof TProperty>> = schemaFileValues || {}
      
      // Compare current property values with schema file values to determine if edited
      // Only compare schema-relevant fields, not database-specific fields like id, modelId
      let isEdited = false
      if (schemaFileValues) {
        // Fields that are schema-relevant and should be compared
        const schemaRelevantFields: (keyof Static<typeof TProperty>)[] = [
          'dataType',
          'ref',
          'refModelName',
          'refValueType',
          'storageType',
          'localStorageDir',
          'filenameSuffix',
        ]
        
        // Check if any schema-relevant field differs between current property and schema file
        isEdited = schemaRelevantFields.some((key) => {
          const currentValue = (property as any)[key]
          const originalValue = (schemaFileValues as any)[key]
          
          // Handle ref fields - compare by name
          if (key === 'ref' || key === 'refModelName') {
            const currentRef = property.refModelName || property.ref
            const originalRef = schemaFileValues.refModelName || schemaFileValues.ref
            // Both undefined/null means no ref, so they're the same
            if (!currentRef && !originalRef) return false
            return currentRef !== originalRef
          }
          
          // For other fields, compare values (handling undefined/null)
          if (currentValue === undefined && originalValue === undefined) return false
          if (currentValue === null && originalValue === null) return false
          if (currentValue === undefined && originalValue === null) return false
          if (currentValue === null && originalValue === undefined) return false
          
          return currentValue !== originalValue
        })
      } else {
        // No schema file values found - this is a runtime-created property
        // Use current property as original, but mark as edited since it hasn't been exported to file
        TPropertyKeys.forEach((key) => {
          if (property[key] !== undefined) {
            (originalValues as any)[key] = property[key]
          }
        })
        // For runtime-created properties, set isEdited = true initially
        isEdited = true
      }

      // Initialize with original values, including isEdited flag (from the row when there is one)
      return this._loadIsEditedFromDb(property, isEdited).then((isEditedFromDb: boolean) => {
        this._sendIfRunning({
          type: 'initializeOriginalValues',
          originalValues,
          schemaName: undefined, // Will be set later if needed
          isEdited: isEditedFromDb,
        })
      }).catch(() => {
        // If we can't load from DB, use computed isEdited value
        this._sendIfRunning({
          type: 'initializeOriginalValues',
          originalValues,
          schemaName: undefined, // Will be set later if needed
          isEdited,
        })
      })
    }).catch(() => {
      // If we can't get schema file values, use current property as original
      const originalValues: Partial<Static<typeof TProperty>> = {}
      TPropertyKeys.forEach((key) => {
        if (property[key] !== undefined) {
          (originalValues as any)[key] = property[key]
        }
      })

      this._sendIfRunning({
        type: 'initializeOriginalValues',
        originalValues,
        schemaName: undefined,
      })
    })
  }

  /**
   * Load isEdited flag from database if property exists in DB
   * @param property - The property data
   * @param fallbackIsEdited - Fallback value if property doesn't exist in DB
   * @returns The isEdited flag from database or fallback value
   */
  private async _loadIsEditedFromDb(
    property: Static<typeof TProperty>,
    fallbackIsEdited: boolean,
  ): Promise<boolean> {
    if (!property.modelName || !property.name) {
      return fallbackIsEdited
    }

    try {
      const db = BaseDb.getAppDb()
      if (!db) {
        return fallbackIsEdited
      }

      // Find this property's model (by modelId when known; model names are only unique per schema)
      const { resolveModelRecord } = await import('@/db/read/resolveModelRecord')
      const modelRecord = await resolveModelRecord(property.modelName, this._ownerModelScope(property), db)
      const modelRecords = modelRecord ? [modelRecord] : []
      
      if (modelRecords.length === 0) {
        return fallbackIsEdited
      }

      // Find property by name and modelId
      const propertyRecords = await db
        .select({ isEdited: propertiesTable.isEdited })
        .from(propertiesTable)
        .where(
          and(
            eq(propertiesTable.name, property.name),
            eq(propertiesTable.modelId, modelRecords[0].id)
          )
        )
        .limit(1)
      
      if (propertyRecords.length > 0) {
        return propertyRecords[0].isEdited ?? false
      }
    } catch {
      // Ignore errors - use fallback value
    }

    return fallbackIsEdited
  }

  /**
   * Resolve refModelId from refModelName by querying the database
   * @param refModelName - The name of the referenced model
   * @returns The database ID of the referenced model, or undefined if not found
   */
  private async _resolveRefModelId(
    refModelName: string,
    property?: Static<typeof TProperty>,
  ): Promise<number | undefined> {
    if (!refModelName) {
      return undefined
    }

    try {
      const db = BaseDb.getAppDb()
      if (!db) {
        return undefined
      }

      // Resolve the ref within the owning model's schema
      const { resolveRefModelRecord } = await import('@/db/read/resolveModelRecord')
      const refModelRecord = await resolveRefModelRecord(
        refModelName,
        property ? this._ownerModelScope(property) : { schemaName: this._getSnapshotContext()._schemaName },
        db,
      )
      
      if (refModelRecord?.id) {
        return refModelRecord.id
      }
    } catch (error) {
      // Ignore errors - model might not exist yet or database not available
      logger(`Error resolving refModelId for model "${refModelName}":`, error)
    }

    return undefined
  }

  /** Which model this property belongs to: its models row id and/or schema. */
  private _ownerModelScope(property: Static<typeof TProperty>): { modelId?: number; schemaName?: string } {
    const context = this._getSnapshotContext() as { modelId?: number; _schemaName?: string }
    const modelId = (property as { modelId?: number }).modelId ?? context.modelId
    return {
      modelId: typeof modelId === 'number' ? modelId : undefined,
      schemaName: context._schemaName,
    }
  }

  /**
   * Get schema file values for this property to use as "original" values
   * This allows comparison with database values to detect edits
   */
  private async _getSchemaFileValues(
    property: Static<typeof TProperty>,
  ): Promise<Partial<Static<typeof TProperty>> | undefined> {
    if (!property.modelName || !property.name) {
      return undefined
    }

    try {
      const { modelId, schemaName } = this._ownerModelScope(property)
      // Synchronous cache hits first: callers compare against these values right after construction,
      // so an extra await here lets every property look "edited" (a draft save each). Only then the
      // DB (by modelId), and never instantiate a Model while its own properties are initializing.
      let model = schemaName ? Model.peekByName(property.modelName, schemaName) : undefined
      if (!model) {
        try {
          model = Model.peekByName(property.modelName)
        } catch {
          model = undefined // ambiguous name; resolve by modelId below
        }
      }
      if (!model && modelId) {
        const { resolveModelRecord } = await import('@/db/read/resolveModelRecord')
        const modelFileId = (await resolveModelRecord(property.modelName, { modelId }))?.schemaFileId
        model = modelFileId ? Model.peek(modelFileId) : undefined
      }
      // Evicted (with its schema) or unloaded while the lookups above ran: don't instantiate its model
      // again from rows that are being deleted.
      if (!model && isActorStopped(this._service)) return undefined
      if (!model) {
        try {
          // An eviction of the model's schema since this instance was built (it may already be
          // stopped) must not re-create the model.
          model = await Model.getByNameAsync(property.modelName, undefined, { since: this._since })
        } catch {
          model = undefined
        }
      }
      
      if (!model || !model.properties || model.properties.length === 0) {
        return undefined
      }

      const schema = modelPropertiesToObject(model.properties)
      // Get the schema file value for this property
      const schemaFileValue = schema[property.name]
      if (!schemaFileValue) {
        return undefined
      }

      // Return schema file values as original values
      const originalValues: Partial<Static<typeof TProperty>> = {
        name: property.name,
        modelName: property.modelName,
        dataType: schemaFileValue.dataType,
        storageType: schemaFileValue.storageType,
        localStorageDir: schemaFileValue.localStorageDir,
        filenameSuffix: schemaFileValue.filenameSuffix,
      }

      // Handle ref fields
      if (schemaFileValue.ref) {
        originalValues.ref = schemaFileValue.ref
        originalValues.refModelName = schemaFileValue.ref
        // Try to get refModelId from database
        const refModelId = await this._resolveRefModelId(schemaFileValue.ref, property)
        if (refModelId) {
          originalValues.refModelId = refModelId
        }
      }

      if (schemaFileValue.refValueType) {
        originalValues.refValueType = schemaFileValue.refValueType
      }

      return originalValues
    } catch {
      return undefined
    }
  }

  /**
   * Set the schema name for this property by looking it up from the model
   * Tries database first (more reliable), then falls back to schema files
   */
  private async _setSchemaName(property: Static<typeof TProperty>): Promise<void> {
    try {
      // create() sets the schema name right after construction when its caller knows it. Don't look it
      // up then: the file fallback below reads and parses every schema file, per property.
      await Promise.resolve()
      if (this._getSnapshotContext()._schemaName) return

      let schemaName: string | undefined
      // From the property data: the instance's own modelId field is never assigned (the reactive proxy
      // serves values from the machine context), so reading this.modelId skipped the DB lookup.
      const { modelId } = this._ownerModelScope(property)

      // Try to get schema name from database first (more reliable)
      if (modelId) {
        try {
          const db = BaseDb.getAppDb()
          if (db) {
            const modelSchemaRecords = await db
              .select({
                schemaName: schemas.name,
              })
              .from(modelSchemas)
              .innerJoin(schemas, eq(modelSchemas.schemaId, schemas.id))
              .innerJoin(modelsTable, eq(modelSchemas.modelId, modelsTable.id))
              .where(eq(modelsTable.id, modelId))
              .limit(1)

            if (modelSchemaRecords.length > 0) {
              schemaName = modelSchemaRecords[0].schemaName
            }
          }
        } catch {
          // Database lookup failed, continue to file-based lookup
        }
      }

      // Fall back to schema file lookup if database didn't work
      if (!schemaName) {
        schemaName = await getSchemaNameFromModel(property.modelName!)
      }

      if (schemaName) {
        // Update the context with the schema name using dedicated event
        this._sendIfRunning({
          type: 'setSchemaName',
          schemaName,
        })
      }
    } catch {
      // If we can't get schema name, that's okay - it will be set later if needed
    }
  }

  /**
   * Resolve schema name from DB when _schemaName is missing (e.g. destroy ran before _setSchemaName finished).
   * Uses context.id (schemaFileId) and context.modelId to query properties → model_schemas → schemas.
   */
  private async _resolveSchemaNameForDestroy(
    db: NonNullable<ReturnType<typeof BaseDb.getAppDb>>,
    context: ModelPropertyMachineContext,
  ): Promise<string | undefined> {
    try {
      let modelId = context.modelId
      const schemaFileId = context.id ?? context._propertyFileId

      // If we don't have modelId, get it from the property row by schemaFileId
      if (modelId == null && schemaFileId) {
        const propRows = await db
          .select({ modelId: propertiesTable.modelId })
          .from(propertiesTable)
          .where(eq(propertiesTable.schemaFileId, schemaFileId))
          .limit(1)
        if (propRows.length > 0 && propRows[0].modelId != null) {
          modelId = propRows[0].modelId
        }
      }

      if (modelId == null) return undefined

      // Resolve modelFileId (string) to database ID (number) if needed - modelSchemas.modelId expects number
      const modelIdNum =
        typeof modelId === 'string' ? (await resolveModelRecord(undefined, { modelFileId: modelId }, db))?.id : modelId
      if (modelIdNum == null) return undefined

      const modelSchemaRecords = await db
        .select({ schemaName: schemas.name })
        .from(modelSchemas)
        .innerJoin(schemas, eq(modelSchemas.schemaId, schemas.id))
        .where(eq(modelSchemas.modelId, modelIdNum))
        .limit(1)

      return modelSchemaRecords.length > 0 ? modelSchemaRecords[0].schemaName ?? undefined : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Manually set the schema name for this property
   * Useful when you know the schema name from context (e.g., when working with Schema instances)
   */
  setSchemaName(schemaName: string): void {
    this._service.send({
      type: 'setSchemaName',
      schemaName,
    })
  }

  static create(
    property: Static<typeof TProperty>,
    options: {
      waitForReady: false
      schemaName?: string
      /** Take a cache hold, released with `unload()`. Default false: a property stays cached without one. */
      hold?: boolean
    },
  ): ModelProperty
  static create(
    property: Static<typeof TProperty>,
    options?: {
      waitForReady?: true
      readyTimeout?: number
      schemaName?: string
      /** Take a cache hold, released with `unload()`. Default false: a property stays cached without one. */
      hold?: boolean
    },
  ): Promise<ModelProperty>
  static create(
    property: Static<typeof TProperty>,
    options?: CreateWaitOptions & { schemaName?: string; hold?: boolean },
  ): ModelProperty | Promise<ModelProperty> {
    if (!property) {
      throw new Error('Property is required')
    }

    const waitForReady = options?.waitForReady !== false
    const readyTimeout = options?.readyTimeout ?? DEFAULT_READY_TIMEOUT_MS
    const schemaName = options?.schemaName
    const hold = options?.hold === true
    // An id the caller passed (not one generated below): the cache may have that property
    const givenId =
      typeof property.id === 'string' ? property.id : ((property as { _propertyFileId?: string })._propertyFileId ?? undefined)

    // Handle 'type' field from JSON schema format - convert to 'dataType'
    // Normalize to PascalCase so lowercase values from JSON (e.g. 'text') work
    const propertyWithId = { ...property }
    const rawType = propertyWithId.dataType ?? (propertyWithId as any).type
    if (rawType) {
      propertyWithId.dataType = normalizeDataType(rawType) as ModelPropertyDataTypes
    }
    if (typeof propertyWithId.refValueType === 'string') {
      propertyWithId.refValueType = normalizeDataType(propertyWithId.refValueType) as ModelPropertyDataTypes
    }

    // Ensure id (schemaFileId) is set correctly
    // Priority: _propertyFileId > id (if string) > generate new
    // If id is a number (old format), use _propertyFileId instead
    if (typeof propertyWithId.id === 'number') {
      // id is a database integer ID, not schemaFileId - use _propertyFileId if available
      if ((propertyWithId as any)._propertyFileId) {
        propertyWithId.id = (propertyWithId as any)._propertyFileId
      } else {
        // Fallback: generate new schemaFileId (shouldn't happen, but safety)
        propertyWithId.id = generateId()
        logger(`ModelProperty.create: id was a number, generated new schemaFileId "${propertyWithId.id}" for property "${property.name}"`)
      }
    } else if (!propertyWithId.id && (propertyWithId as any)._propertyFileId) {
      // id is not set but _propertyFileId is available - use it
      propertyWithId.id = (propertyWithId as any)._propertyFileId
    } else if (!propertyWithId.id) {
      // Generate id (schemaFileId) if not provided (for new properties)
      // This ensures new properties can trigger write process
      propertyWithId.id = generateId()
      logger(`ModelProperty.create: Generated new id (schemaFileId) "${propertyWithId.id}" for property "${property.name}"`)
    }

    // By id, else by `modelName:name`. Model names are only unique per schema: a property cached
    // under that name may be another schema's. (Not only by id: the same property is often created
    // first with a generated id, then with its real one.)
    const nameKey =
      propertyWithId.modelName && propertyWithId.name ? `${propertyWithId.modelName}:${propertyWithId.name}` : undefined
    const isOtherProperty = (cachedContext: ModelPropertyMachineContext): boolean =>
      (typeof propertyWithId.modelId === 'number' &&
        typeof cachedContext.modelId === 'number' &&
        cachedContext.modelId !== propertyWithId.modelId) ||
      (!!schemaName && !!cachedContext._schemaName && cachedContext._schemaName !== schemaName)
    const cachedByName = this.cache.peek(nameKey)
    const nameTakenByOther = !!cachedByName && isOtherProperty(cachedByName._getSnapshotContext())
    const cached = this.cache.peek(givenId) ?? (nameTakenByOther ? undefined : cachedByName)

    if (cached) {
      const instance = cached
      const cachedContext = instance._getSnapshotContext()
      
      // Update cached instance if new property data has fields that the cached instance doesn't have
      // This handles cases where the property was created without ref initially, but now we have ref from schema
      const needsUpdate: any = {}
      if (propertyWithId.ref && !cachedContext.ref) {
        needsUpdate.ref = propertyWithId.ref
      }
      if (propertyWithId.refModelName && !cachedContext.refModelName) {
        needsUpdate.refModelName = propertyWithId.refModelName
      }
      if (propertyWithId.refModelId && !cachedContext.refModelId) {
        needsUpdate.refModelId = propertyWithId.refModelId
      }
      // Rules defined in code: an instance cached from a row that doesn't have them takes them,
      // and so does the row's definition.
      if (propertyWithId.validation && !cachedContext.validation) {
        needsUpdate.validation = propertyWithId.validation
      }
      if (propertyWithId.htmlEmbeddedDataUriPolicy && !cachedContext.htmlEmbeddedDataUriPolicy) {
        needsUpdate.htmlEmbeddedDataUriPolicy = propertyWithId.htmlEmbeddedDataUriPolicy
      }
      const codeDefined = definitionOnlyFields(propertyWithId)
      if (Object.keys(codeDefined).length > 0 && typeof propertyWithId.id === 'string') {
        void persistDefinitionFields({ schemaFileId: propertyWithId.id }, codeDefined).catch((error) =>
          logger(`Could not store the definition of property "${property.name}": ${error}`),
        )
      }
      
      if (Object.keys(needsUpdate).length > 0) {
        instance._service.send({
          type: 'updateContext',
          ...needsUpdate,
        })
      }
      
      if (hold) this.cache.holdInstance(instance)
      if (!waitForReady) return instance
      return ModelProperty.readyOrRelease(instance, readyTimeout, hold)
    }

    const newInstance = new this(propertyWithId)
    
    // Set schema name before async operations so the model lookup is scoped to the right schema
    if (schemaName) {
      newInstance._service.send({
        type: 'setSchemaName',
        schemaName,
      })
    }
    
    // Wrap instance in Proxy for reactive property access
    const proxiedInstance = createReactiveProxy<ModelProperty>({
      instance: newInstance,
      service: newInstance._service,
      trackedProperties: TPropertyKeys,
      getContext: (instance) => {
        const context = instance._getSnapshotContext()
        return context
      },
      sendUpdate: (instance, prop: string, value: any) => {
        instance._assertLoaded(`set ${prop} on`)
        const currentContext = instance._getSnapshotContext()
        if ((currentContext as Record<string, unknown>)[prop] === value) return // No-op, avoid triggering machine
        instance._service.send({
          type: 'updateContext',
          [prop]: value,
        })
      },
    })
    
    this.cache.add(proxiedInstance, [propertyWithId.id, nameTakenByOther ? undefined : nameKey], { hold })
    // A property is often created with a generated id and gets its real one later: key it by that too
    let keyedId = propertyWithId.id
    const idWatch = newInstance._service.subscribe((snapshot) => {
      const id = snapshot.context.id
      if (!id || id === keyedId) return
      if (keyedId) this.cache.removeKey(proxiedInstance, keyedId)
      keyedId = id
      this.cache.addKey(proxiedInstance, id)
    })
    onEntityTeardown(proxiedInstance, () => idWatch.unsubscribe())

    // A property with a model (modelId or modelName) and an id (schemaFileId) writes its row
    const propertyFileId = propertyWithId.id // id is now the schemaFileId (string)
    const hasModelId = propertyWithId.modelId || propertyWithId.modelName
    // A _dbId means the data was loaded from an existing row (createById, getPropertySchema), so
    // there's nothing to write. Writing it back anyway raced deletes of that row's model (FK error).
    const isPersisted = typeof (propertyWithId as { _dbId?: unknown })._dbId === 'number'

    // Settles when the row write finishes; create() waits for it when waitForReady is on, so a
    // failed write rejects create() instead of resolving with nothing in the DB.
    let writeDone: Promise<void> = Promise.resolve()
    const codeDefined = definitionOnlyFields(propertyWithId)
    if (isPersisted && Object.keys(codeDefined).length > 0 && !definitionsReadFromRow.has(property)) {
      // The row exists (a schema file's, or an earlier run's); rules defined in code go into its
      // definition now rather than at the next saveNewVersion.
      writeDone = persistDefinitionFields({ id: (propertyWithId as { _dbId: number })._dbId }, codeDefined).catch(
        (error) => logger(`Could not store the definition of property "${property.name}": ${error}`),
      )
    }
    if (hasModelId && propertyFileId && !isPersisted) {
      writeDone = this.persistNewProperty(proxiedInstance, propertyWithId, propertyFileId)
    }
    
    // Ready once its row is written (when it had none) and its original values are known
    void runEntityLoad(proxiedInstance, async () => {
      await Promise.all([writeDone, newInstance._originalValuesLoaded.catch(() => {})])
    })

    if (!waitForReady) return proxiedInstance
    return ModelProperty.readyOrRelease(proxiedInstance, readyTimeout, hold)
  }

  /** The property once ready; a call that took a hold gives it back when it isn't ready in time. */
  private static async readyOrRelease(property: ModelProperty, timeout: number, held: boolean): Promise<ModelProperty> {
    try {
      await waitForEntityReady(property, { timeout })
    } catch (error) {
      if (held) property.unload()
      throw error
    }
    return property
  }

  /**
   * Writes the row of a property ModelProperty.create made, under the model row its modelId (row id
   * or file id) or modelName names. Resolves without writing once the instance is stopped; rejects
   * when the model has no row or the write fails.
   */
  private static async persistNewProperty(
    instance: ModelProperty,
    property: Static<typeof TProperty>,
    propertyFileId: string,
  ): Promise<void> {
    const service = instance.getService()
    const findModelId = async (): Promise<number | undefined> => {
      if (typeof property.modelId === 'number') return property.modelId
      if (typeof property.modelId === 'string') {
        const row = await resolveModelRecord(undefined, { modelFileId: property.modelId })
        if (row?.id) return row.id
      }
      if (!property.modelName) return undefined
      // With a schema name only that schema's model counts (no name-only fallback)
      const row = await resolveModelRecord(property.modelName, {
        modelFileId: property.modelName,
        schemaName: service.getSnapshot().context._schemaName,
        strict: true,
      })
      return row?.id
    }
    const modelId = await findModelId().catch((error) => {
      logger(`Could not resolve the model of property "${property.name}": ${error}`)
      return undefined
    })
    if (!modelId) {
      throw new Error(
        `Cannot write property "${property.name}": model ${property.modelName ?? property.modelId} has no database row`,
      )
    }
    // Unloaded or evicted (e.g. Schema.destroy) before the write started: nothing to write to
    if (isActorStopped(service)) return

    this.trackPendingWrite(propertyFileId, modelId)
    try {
      await saveDefinition({
        type: 'property',
        propertyFileId,
        data: () => {
          // A rename made since create is written, not the name create got
          const context = service.getSnapshot().context
          return {
            modelId,
            name: context.name ?? property.name!,
            dataType: context.dataType ?? property.dataType!,
            refModelId: context.refModelId ?? property.refModelId,
            refModelName: context.refModelName ?? property.refModelName,
            refValueType: context.refValueType ?? property.refValueType,
            required: context.required ?? property.required,
            storageType: context.storageType ?? property.storageType,
            localStorageDir: context.localStorageDir ?? property.localStorageDir,
            filenameSuffix: context.filenameSuffix ?? property.filenameSuffix,
            // Stored in the row's definition column with the rest
            ...definitionOnlyFields(property),
          }
        },
      })
    } catch (error) {
      this.clearPendingWrite(propertyFileId, 'error')
      throw new Error(
        `Failed to write property "${property.name}": ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    void this.completePendingWrite(propertyFileId, modelId)
  }

  /**
   * Make the property's model hold it: the instance stays cached and running for its model, and app
   * holders' unload calls don't stop it. Teardown of the model releases it. Without a cached model
   * (it was unloaded meanwhile) nothing holds it.
   * @internal Used by the model's property loading.
   */
  static holdForModel(instance: ModelProperty, model?: Model): void {
    const context = instance._getSnapshotContext()
    const owner =
      model ??
      Model.cache.instances((candidate) => {
        const modelContext = candidate.getService().getSnapshot().context
        if (typeof context.modelId === 'number') return modelContext._dbId === context.modelId
        return (
          modelContext.modelName === context.modelName &&
          (!context._schemaName || modelContext.schemaName === context._schemaName)
        )
      })[0]
    if (owner) holdChild(owner, instance, this.cache)
  }

  /** The cached ModelProperty with this propertyFileId. Takes no hold unless `hold: true`. */
  static getById(propertyFileId: string, options?: { hold?: boolean }): ModelProperty | undefined {
    return options?.hold ? this.cache.hold(propertyFileId) : this.cache.peek(propertyFileId)
  }

  /**
   * Takes one more hold on a cached, running instance, released with `unload()`. False (and no
   * hold) when the instance isn't cached or was stopped.
   */
  static retain(instance: ModelProperty): boolean {
    return instance.getService().getSnapshot().status === 'active' && this.cache.holdInstance(instance)
  }

  /**
   * Create or get ModelProperty instance by propertyFileId
   * Queries the database to find the property if not cached. Takes no hold unless `hold: true`
   * (its model holds it either way).
   */
  static async createById(
    propertyFileId: string,
    options?: {
      /** Take a cache hold, released with `unload()`. Default false. */
      hold?: boolean
      /**
       * evictionLog.now() from when the caller's work started. An eviction of the property's model
       * or schema since then makes this return undefined instead of re-creating it. Defaults to now.
       */
      since?: number
    },
  ): Promise<ModelProperty | undefined> {
    if (!propertyFileId) {
      return undefined
    }

    // Cached (an app may have created it before its model's load got here): its model holds it too
    const cachedInstance = this.getById(propertyFileId, options)
    if (cachedInstance) {
      this.holdForModel(cachedInstance)
      return cachedInstance
    }

    // Query database to get property data from ID
    const db = BaseDb.getAppDb()
    if (!db) {
      return undefined
    }
    const since = options?.since ?? evictionLog.now()

    const propertyRecords = await db
      .select()
      .from(propertiesTable)
      .where(eq(propertiesTable.schemaFileId, propertyFileId))
      .limit(1)

    if (propertyRecords.length === 0) {
      return undefined
    }

    const propertyRecord = propertyRecords[0]

    // Get model name
    const modelRecords = await db
      .select({ name: modelsTable.name })
      .from(modelsTable)
      .where(eq(modelsTable.id, propertyRecord.modelId))
      .limit(1)

    if (modelRecords.length === 0) {
      return undefined
    }

    const modelName = modelRecords[0].name

    // id is the schemaFileId (string), _dbId the row id
    const definition = await getPropertyDefinition(propertyRecord.id, db)
    if (!definition) return undefined
    const propertyData = {
      ...definition,
      id: propertyFileId,
      modelName,
      required: definition.required ?? false,
    } as Static<typeof TProperty>
    definitionsReadFromRow.add(propertyData)

    // Load isEdited from database
    const isEditedFromDb = propertyRecord.isEdited ?? false

    // Its model's schema was evicted while we read the rows (e.g. a model's property lookup in flight
    // during Schema.destroy or test cleanup): don't bring the property back.
    if (evictionLog.now() !== since) {
      const owners = await db
        .select({ schemaName: schemas.name, modelFileId: modelsTable.schemaFileId })
        .from(modelSchemas)
        .innerJoin(schemas, eq(schemas.id, modelSchemas.schemaId))
        .innerJoin(modelsTable, eq(modelsTable.id, modelSchemas.modelId))
        .where(eq(modelSchemas.modelId, propertyRecord.modelId))
      if (
        owners.length === 0 ||
        owners.some((row: { schemaName: string | null; modelFileId: string | null }) =>
          evictionLog.evictedSince([`schema:${row.schemaName}`, `model:${row.modelFileId}`], since),
        )
      ) {
        return undefined
      }
    }

    // Create ModelProperty instance (sync for createById so we can send updateContext)
    const instance = this.create(propertyData, { waitForReady: false, hold: options?.hold })
    // Loaded for its model (Model's property list), not held by a caller
    this.holdForModel(instance)
    
    // Set isEdited from database after creation
    if (isEditedFromDb) {
      instance._service.send({
        type: 'updateContext',
        _isEdited: true,
      })
    }
    
    return instance
  }

  /**
   * Gives cached properties of a renamed model its new name (and the `modelName:name` key), and
   * those that point at it the new `ref`. Unlike {@link refreshFromDb} also those with unsaved
   * edits: a draft save writes the ref by name, which would add a model under the old one.
   */
  static followModelRenames(renames: ModelRename[]): void {
    const rekeyed: Array<{ instance: ModelProperty; propertyFileId: string }> = []
    for (const instance of this.cache.instances()) {
      if (isActorStopped(instance._service)) continue
      const context = instance._getSnapshotContext()
      const propertyFileId = context.id
      if (!propertyFileId) continue
      const own = renames.find((rename) => rename.propertyFileIds.has(propertyFileId) && context.modelName === rename.from)
      const target = renames.find(
        (rename) => rename.refPropertyFileIds.has(propertyFileId) && (context.refModelName ?? context.ref) === rename.from,
      )
      if (!own && !target) continue
      if (own && this.cache.keysOf(instance).includes(`${context.modelName}:${context.name}`)) {
        this.cache.setKeys(instance, [propertyFileId])
        rekeyed.push({ instance, propertyFileId })
      }
      instance._service.send({
        type: 'syncedFromStorage',
        values: { ...(own && { modelName: own.to }), ...(target && { ref: target.to, refModelName: target.to }) },
      })
    }
    // Once every old key is given up, so the properties of two models that swap names don't collide
    for (const { instance, propertyFileId } of rekeyed) {
      const { modelName, name } = instance._getSnapshotContext()
      const nameKey = `${modelName}:${name}`
      if (!this.cache.peek(nameKey)) this.cache.setKeys(instance, [propertyFileId, nameKey])
    }
  }

  /**
   * Give cached instances of these properties the values their rows now have (e.g. after a schema
   * update reloaded them: renamed, dataType or storage changed). Nothing else updates them: createById
   * and the Model's property refresh return a cached instance as is. A renamed instance's
   * "modelName:oldName" cache entry is re-keyed so creating the property by its new name finds it,
   * and one its schema file dropped is no longer found by name.
   * Instances with unsaved edits are left alone, as addModelsToDb leaves edited rows alone.
   */
  static async refreshFromDb(propertyFileIds: string[]): Promise<void> {
    const ids = new Set(propertyFileIds.filter(Boolean))
    if (ids.size === 0) return
    const db = BaseDb.getAppDb()
    if (!db) return

    const rows = await db
      .select({ property: propertiesTable, refModelName: modelsTable.name })
      .from(propertiesTable)
      .leftJoin(modelsTable, eq(modelsTable.id, propertiesTable.refModelId))
      .where(inArray(propertiesTable.schemaFileId, [...ids]))

    const renamed: Array<{ instance: ModelProperty; propertyFileId: string; nameKey: string }> = []
    for (const row of rows) {
      const propertyFileId = row.property.schemaFileId
      if (!propertyFileId || !row.property.name) continue
      const definition = propertyDefinitionFromRow(row.property, row.refModelName)
      const dataType = definition.dataType as ModelPropertyDataTypes
      const rowValues: Partial<Static<typeof TProperty>> = {
        name: definition.name,
        dataType,
        refValueType: definition.refValueType,
        required: definition.required ?? false,
        storageType: definition.storageType,
        localStorageDir: definition.localStorageDir,
        filenameSuffix: definition.filenameSuffix,
        // Only when the row has them: rules code just set may not be stored yet
        ...definitionOnlyFields(definition),
      }
      if (definition.refModelId) {
        rowValues.refModelId = definition.refModelId
        if (row.refModelName) {
          rowValues.ref = row.refModelName
          rowValues.refModelName = row.refModelName
        }
      } else if (dataType !== ModelPropertyDataTypes.Relation && dataType !== ModelPropertyDataTypes.List) {
        // No longer a reference. (A Relation/List row without refModelId may just not have its
        // referenced model's row yet, so keep the instance's ref then.)
        rowValues.refModelId = undefined
        rowValues.ref = undefined
        rowValues.refModelName = undefined
      }

      for (const instance of this.cache.instances()) {
        if (isActorStopped(instance._service)) continue
        const context = instance._getSnapshotContext()
        if (context.id !== propertyFileId) continue
        const keyedByName = this.cache.keysOf(instance).includes(`${context.modelName}:${context.name}`)
        // Its name can be given to a property again, which mustn't find this one
        if (row.property.isDropped && keyedByName) this.cache.setKeys(instance, [propertyFileId])
        if (context._isEdited) continue
        if (!row.property.isDropped && context.modelName && (!keyedByName || context.name !== definition.name)) {
          renamed.push({ instance, propertyFileId, nameKey: `${context.modelName}:${definition.name}` })
          this.cache.setKeys(instance, [propertyFileId])
        }

        const changed = Object.fromEntries(
          Object.entries(rowValues).filter(
            ([key, value]) =>
              typeof value === 'object' && value !== null
                ? JSON.stringify((context as Record<string, unknown>)[key]) !== JSON.stringify(value)
                : (context as Record<string, unknown>)[key] !== value,
          ),
        ) as Partial<Static<typeof TProperty>>
        if (Object.keys(changed).length === 0) continue

        instance._service.send({ type: 'syncedFromStorage', values: changed })
      }
    }
    // Renamed: creating the property by its new name finds it. Keyed once every old name is given
    // up, so two properties that swapped names each get the other's key.
    for (const { instance, propertyFileId, nameKey } of renamed) {
      if (!this.cache.peek(nameKey)) this.cache.setKeys(instance, [propertyFileId, nameKey])
    }
    // Which properties their models list: in Node (no reactive liveQuery) nothing else drops one or
    // brings it back
    for (const modelId of new Set<number>(rows.map((row: (typeof rows)[number]) => row.property.modelId))) await Model.refreshPropertiesForDbId(modelId)
  }

  /**
   * Find ModelProperty instance by propertyFileId
   * Waits for the property to be fully loaded (idle state) by default. Takes no hold unless
   * `hold: true`; a call that throws keeps none.
   * @param options - Find options including propertyFileId and wait configuration
   * @returns ModelProperty instance if found, undefined otherwise
   */
  static async find({
    propertyFileId,
    waitForReady = true,
    readyTimeout = DEFAULT_READY_TIMEOUT_MS,
    hold = false,
  }: {
    propertyFileId: string
    waitForReady?: boolean
    readyTimeout?: number
    hold?: boolean
  }): Promise<ModelProperty | undefined> {
    if (!propertyFileId) {
      return undefined
    }

    const property = await ModelProperty.createById(propertyFileId, { hold })
    if (property && waitForReady) await ModelProperty.readyOrRelease(property, readyTimeout, hold)
    return property
  }

  /**
   * Get all ModelProperty instances for a model.
   * Loads property rows from DB for the given modelFileId, creates instances via createById, optionally waits for idle.
   * Takes no holds unless `hold: true`.
   */
  static async all(
    modelFileId: string,
    options?: { waitForReady?: boolean; readyTimeout?: number; hold?: boolean },
  ): Promise<ModelProperty[]> {
    const { waitForReady = false, readyTimeout = DEFAULT_READY_TIMEOUT_MS, hold = false } = options ?? {}
    if (!modelFileId) {
      return []
    }

    const rows = await getModelPropertiesData(modelFileId)
    const instances: ModelProperty[] = []

    for (const row of rows) {
      if (row.schemaFileId) {
        const instance = await this.createById(row.schemaFileId)
        if (instance) {
          instances.push(instance)
        }
      }
    }

    if (waitForReady && instances.length > 0) {
      await Promise.all(instances.map((property) => waitForEntityReady(property, { timeout: readyTimeout })))
    }
    // Once nothing can throw, so a failed call keeps no holds
    if (hold) for (const property of instances) this.cache.holdInstance(property)

    return instances
  }

  /**
   * Track a pending write for a property
   */
  static trackPendingWrite(propertyFileId: string, modelId: number): void {
    this.pendingWrites.set(propertyFileId, {
      propertyFileId,
      modelId,
      status: 'pending',
      timestamp: Date.now(),
    })
  }

  /**
   * A property write succeeded: add the property to its model's property ids, then drop the pending
   * write. In that order, `Model.properties` (property ids + pending writes) never misses it; in Node,
   * where the Model has no reactive liveQuery, nothing else would add it.
   */
  private static async completePendingWrite(propertyFileId: string, modelId: number): Promise<void> {
    try {
      await Model.refreshPropertiesForDbId(modelId)
    } catch (error) {
      logger(`Refreshing properties of model ${modelId} after writing "${propertyFileId}" failed: ${error}`)
    }
    this.clearPendingWrite(propertyFileId, 'success')
  }

  /**
   * Clear or update pending write status
   */
  static clearPendingWrite(propertyFileId: string, status: 'success' | 'error' = 'success'): void {
    const write = this.pendingWrites.get(propertyFileId)
    if (write) {
      if (status === 'success') {
        // Remove successful writes from pendingWrites
        this.pendingWrites.delete(propertyFileId)
        logger(`Cleared pending write for property "${propertyFileId}" (status: success)`)
      } else {
        // Update status to error but keep in map (for debugging/retry purposes)
        write.status = 'error'
        this.pendingWrites.set(propertyFileId, write)
        logger(`Marked pending write as error for property "${propertyFileId}"`)
      }
    }
  }

  /**
   * Get all pending property IDs for a model
   */
  static getPendingPropertyIds(modelId: number): string[] {
    return Array.from(this.pendingWrites.entries())
      .filter(([_, write]) => write.modelId === modelId && write.status !== 'error')
      .map(([propertyFileId]) => propertyFileId)
  }

  /**
   * Get modelId for a property that has a pending write (row may not be in DB yet).
   * Used to resolve modelName when validating a just-created property rename.
   */
  static getPendingModelId(propertyFileId: string): number | undefined {
    return this.pendingWrites.get(propertyFileId)?.modelId
  }

  /** Throws EntityUnloadedError, naming the property, when this instance was destroyed or evicted. */
  private _assertLoaded(action: string): void {
    if (!isEntityTornDown(this)) return
    const { modelName, name, id } = this._getSnapshotContext()
    throw new EntityUnloadedError(
      `Cannot ${action} property ${modelName ?? '?'}.${name ?? '?'} (${id ?? 'no id'}): this ModelProperty instance ` +
        'was destroyed or evicted. Look the property up again (ModelProperty.find).',
    )
  }

  getService(): ModelPropertyService {
    return this._service
  }

  private _getSnapshot(): ModelPropertySnapshot {
    return this._service.getSnapshot() as ModelPropertySnapshot
  }

  public _getSnapshotContext(): ModelPropertyMachineContext {
    return this._getSnapshot().context
  }

  get path() {
    const workingDir = BaseFileManager.getWorkingDir()
    if (!this.localStorageDir || !this.name || !this.filenameSuffix) {
      return undefined
    }
    return `${workingDir}/${this.localStorageDir}/${this.name}${this.filenameSuffix || ''}`
  }

  /** Resolves once `status` is `ready`; rejects when the load failed or `timeout` ms pass. */
  waitForReady(options?: { timeout?: number }): Promise<void> {
    return waitForEntityReady(this, options)
  }

  /** `loading` until its row is written (when it had none) and its original values are known. */
  get status() {
    return entityStatus(this)
  }

  get isEdited() {
    const context = this._getSnapshotContext()
    // First check in-memory state
    if (context._isEdited !== undefined) {
      return context._isEdited
    }
    // Fall back to reading from database if we have _dbId
    if (context._dbId) {
      // Load from database asynchronously (fire-and-forget for now)
      // For synchronous getter, we'll need to cache it or make it async
      // For now, return false if not in context
      return false
    }
    return false
  }

  get validationErrors() {
    return this._getSnapshotContext()._validationErrors || []
  }

  get isValid() {
    const errors = this.validationErrors
    return errors.length === 0
  }

  /**
   * Validate the property
   * @returns Validation result
   */
  async validate(): Promise<{ isValid: boolean; errors: any[] }> {
    this._service.send({ type: 'validateProperty' })
    // Settles back in idle; after 5 s, the errors so far
    await waitFor(this._service, (snapshot) => snapshot.value === 'idle', { timeout: 5_000 }).catch(() => {})
    const errors = this._getSnapshotContext()._validationErrors || []
    return { isValid: errors.length === 0, errors }
  }

  save(): void {
    this._assertLoaded('save')
    const snapshot = this._service.getSnapshot()
    const isAlreadySaving =
      typeof snapshot.value === 'object' && snapshot.value !== null && 'saveToSchema' in snapshot.value
    if (isAlreadySaving) {
      return
    }
    const context = snapshot.context
    if (!context._isEdited) return // No changes to persist
    // Validation will happen automatically in the machine before saving
    this._service.send({
      type: 'saveToSchema',
    })
  }

  /**
   * Reload property from database
   * This refreshes the actor context with the latest data from the database
   * Note: ModelProperty doesn't have a dedicated load actor, so this will
   * re-initialize from the current property data
   */
  async reload(): Promise<void> {
    // ModelProperty doesn't have a separate load mechanism
    // It's loaded as part of the Model/Schema
    // This method is provided for API consistency
    // To actually reload, you'd need to reload the parent Model or Schema
    logger('ModelProperty.reload() called - ModelProperty is loaded as part of Model/Schema. Reload the parent Model or Schema instead.')
    // No-op for now, but could be enhanced to reload from DB if needed
  }

  /**
   * Force-evict cached ModelProperty instances for the given models, ignoring refCounts, and stop
   * their services. Used by Schema.destroy() so a re-imported schema gets fresh instances instead of
   * ones holding a deleted row's _dbId.
   */
  static evictForModels(modelNames: string[], schemaName?: string): void {
    if (modelNames.length === 0) return
    const names = new Set(modelNames)
    evictEntities(this.cache, (property) => {
      const context = property._getSnapshotContext()
      if (!context.modelName || !names.has(context.modelName)) return false
      return !schemaName || !context._schemaName || context._schemaName === schemaName
    })
  }

  /**
   * Force-evict one model's cached properties (Model.destroy): by its row id when the property has
   * one, else by model and schema name.
   */
  static evictForModel(model: { modelName?: string; schemaName?: string; modelId?: number }): void {
    evictEntities(this.cache, (property) => {
      const context = property._getSnapshotContext()
      if (typeof context.modelId === 'number' && typeof model.modelId === 'number') {
        return context.modelId === model.modelId
      }
      if (!model.modelName || context.modelName !== model.modelName) return false
      return !model.schemaName || !context._schemaName || context._schemaName === model.schemaName
    })
  }

  /**
   * Releases this caller's hold, if it took one. The property stays cached (see
   * `ModelProperty.cache`); only `destroy`, eviction or client stop stop it.
   */
  unload(): void {
    releaseEntity(this, ModelProperty.cache)
  }

  /**
   * Destroy the model property: delete its row, remove it from its Schema's context, and stop it
   * whoever holds it.
   */
  async destroy(): Promise<void> {
    const context = this._getSnapshotContext()
    await destroyEntity(this, ModelProperty.cache, async () => {
      const db = BaseDb.getAppDb()
      const modelName = context.modelName
      const propertyName = context.name
      const propertyFileId = context.id ?? context._propertyFileId
      if (db && propertyFileId) {
        const [row] = await db
          .select({ id: propertiesTable.id })
          .from(propertiesTable)
          .where(eq(propertiesTable.schemaFileId, propertyFileId))
          .limit(1)
        if (row) {
          const { detachPropertyRows } = await import('@/helpers/entity/detachRowsBeforeDelete')
          await detachPropertyRows(db, [row.id])
          await db.delete(propertiesTable).where(eq(propertiesTable.id, row.id))
        }
      }
      if (!modelName || !propertyName) return

      // Resolve schema name from DB when _schemaName is missing (e.g. destroy ran before _setSchemaName finished)
      const schemaName = context._schemaName ?? (db ? await this._resolveSchemaNameForDestroy(db, context) : undefined)
      if (!schemaName) return
      const schema = await Schema.find({ schemaName, waitForReady: false })
      const schemaContext = schema?.getService().getSnapshot().context
      if (schema && schemaContext?.models?.[modelName]?.properties?.[propertyName]) {
        const updatedModels = { ...schemaContext.models }
        const updatedProperties = { ...updatedModels[modelName].properties }
        delete updatedProperties[propertyName]
        updatedModels[modelName] = { ...updatedModels[modelName], properties: updatedProperties }
        schema.getService().send({ type: 'updateContext', models: updatedModels })
        schema.getService().send({ type: 'markAsDraft', propertyKey: `property:${modelName}:${propertyName}` })
      }
    })
  }
}

addCachedPropertyRefresher((propertyFileIds) => ModelProperty.refreshFromDb(propertyFileIds))
addModelRenameFollower((renames) => ModelProperty.followModelRenames(renames))
