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
 * Thrown when a model would take a name that another model of its schema had before (ADR 0043).
 * Items published under that name are still the other model's, so a new model can't use it. From a
 * rename in code it is `lastSaveError`, and the model keeps its name.
 */
export class ModelNameRetiredError extends Error {
  readonly modelName: string
  /** The model that had the name. */
  readonly heldBy: string

  constructor(modelName: string, heldBy: string) {
    super(
      `"${modelName}" is an earlier name of model "${heldBy}", whose published items are still under it on EAS. ` +
        `Use another name, or rename "${heldBy}" back to "${modelName}".`,
    )
    this.name = 'ModelNameRetiredError'
    this.modelName = modelName
    this.heldBy = heldBy
  }
}
