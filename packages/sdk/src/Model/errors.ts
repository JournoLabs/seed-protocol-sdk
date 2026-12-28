/**
 * Thrown when a model name exists in more than one schema and nothing says which one is meant.
 * Model names are only unique within a schema; pass `schemaName` (or `modelFileId`) to choose.
 */
export class AmbiguousModelError extends Error {
  readonly modelName: string
  readonly schemaNames: string[]

  constructor(modelName: string, schemaNames: string[]) {
    const names = [...new Set(schemaNames)].sort()
    super(
      `Model "${modelName}" exists in schemas ${names.map((n) => `"${n}"`).join(', ')}; ` +
        `pass schemaName (or modelFileId) to choose one.`,
    )
    this.name = 'AmbiguousModelError'
    this.modelName = modelName
    this.schemaNames = names
  }
}

/**
 * Recorded as `lastSaveError` when a model with published items is renamed in code. A Seed's EAS
 * schema can't change, so its published items can't take the new name. The model keeps its name.
 */
export class ModelRenameError extends Error {
  readonly modelName: string
  readonly newName: string
  /** Items on chain (synced ones too) or being published. */
  readonly publishedItems: number

  constructor(modelName: string, newName: string, publishedItems: number) {
    super(
      `Model "${modelName}" can't be renamed to "${newName}": it has ${publishedItems} published ` +
        `item${publishedItems === 1 ? '' : 's'}, which stay under "${modelName}" on EAS. Add "${newName}" as a new model instead.`,
    )
    this.name = 'ModelRenameError'
    this.modelName = modelName
    this.newName = newName
    this.publishedItems = publishedItems
  }
}
