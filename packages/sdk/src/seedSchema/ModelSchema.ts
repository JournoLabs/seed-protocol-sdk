import { integer, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core'
import { relations } from 'drizzle-orm'
import { InferInsertModel, InferSelectModel } from 'drizzle-orm'


export const models = sqliteTable(
  'models',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    schemaFileId: text('schema_file_id'), // ID from JSON file for change tracking - must be unique
    isEdited: integer('is_edited', { mode: 'boolean' }), // true if model has been edited locally, false if matches schema file
    // Names the model had before (ADR 0043): those its schema files declare and the renames this
    // database saw. Items published under them stay under them on EAS. Null when there are none.
    previousNames: text('previous_names', { mode: 'json' }).$type<string[]>(),
  },
  (table) => {
    return {
      uniqueSchemaFileId: unique('unique_schema_file_id').on(table.schemaFileId),
    }
  }
)

export const modelsRelations = relations(models, ({ many }) => ({
  properties: many(properties),
}))

export type NewModelRecord = typeof models.$inferInsert
export type ModelRecordType = typeof models.$inferSelect

export const properties = sqliteTable(
  'properties',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    dataType: text('data_type').notNull(),
    modelId: integer('model_id')
      .notNull()
      .references(() => models.id),
    refModelId: integer('ref_model_id').references(() => models.id),
    refValueType: text('ref_value_type'),
    schemaFileId: text('schema_file_id'), // ID from JSON file for change tracking
    isEdited: integer('is_edited', { mode: 'boolean' }), // true if property has been edited locally, false if matches schema file
    required: integer('required', { mode: 'boolean' }), // true if relation/image property is required (publish fails when related item not found)
    // Storage settings from the schema file's `storage: { type, path, extension }`, in the internal
    // shape ModelProperty uses. Null when the property has no storage config.
    storageType: text('storage_type'), // 'ItemStorage' | 'PropertyStorage'
    localStorageDir: text('local_storage_dir'), // storage.path, e.g. '/html'
    filenameSuffix: text('filename_suffix'), // storage.extension, e.g. '.html'
    // The whole definition as JSON: the schema file's property object, or a code-defined one
    // (validation, htmlEmbeddedDataUriPolicy, description and any other field). The columns above
    // win for the fields they hold. Read through helpers/propertyDefinition.
    definition: text('definition'),
    // The model's schema file no longer has this property. The row stays for the values and uids that
    // point at it, but it isn't listed, validated or published (db/read/liveProperties).
    isDropped: integer('is_dropped', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => {
    return {
      uniqueNameModelId: unique('unique_name_model_id').on(
        table.name,
        table.modelId,
      ),
      uniqueSchemaFileId: unique('unique_property_schema_file_id').on(table.schemaFileId),
    }
  },
)

export const propertiesRelations = relations(properties, ({ one }) => ({
  model: one(models),
  refModel: one(models),
}))

export type NewPropertyRecord = InferInsertModel<typeof properties>
export type PropertyType = InferSelectModel<typeof properties>
