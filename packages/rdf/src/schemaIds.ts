import { sha3_256 } from '@noble/hashes/sha3.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { LensSchema } from './lens.js'

/**
 * The id the SDK gives a schema (`deriveSchemaFileId(name)`), model (`(name, model)`) or property
 * (`(name, model, property)`) that its schema file leaves without one: the first 10 hex characters
 * of the SHA3-256 of the names joined with `/`. Kept equal to the SDK's by a test vector in each
 * package; rdf doesn't import the SDK.
 */
export const deriveSchemaId = (...names: string[]): string =>
  bytesToHex(sha3_256(utf8ToBytes(names.join('/')))).slice(0, 10)

/**
 * The schema with the ids its file leaves out filled in as the SDK fills them, so a hand-written
 * `seed.schema.json` without ids reads the same as the file the SDK writes. Needs `metadata.name`;
 * without it the schema is returned as it is. The SDK keeps ids a stored schema already had, so
 * the two differ when an app's file once carried other ids and then dropped them.
 */
export function withSchemaIds<T extends LensSchema>(schema: T): T {
  const name = schema.metadata?.name
  if (!name || !needsIds(schema)) return schema
  // Ids are unique across the file, as the SDK's fillModelIds and fillPropertyIds keep them
  const idsOf = (entries: ({ id?: string } | undefined)[]) => new Set(entries.flatMap((entry) => (entry?.id ? [entry.id] : [])))
  const modelIds = idsOf(Object.values(schema.models))
  const propertyIds = idsOf(Object.values(schema.models).flatMap((model) => Object.values(model.properties ?? {})))
  const models = Object.fromEntries(
    Object.entries(schema.models).map(([modelName, model]) => [
      modelName,
      {
        ...model,
        id: model.id ?? unclaimedId([name, modelName], modelIds),
        properties: Object.fromEntries(
          Object.entries(model.properties ?? {}).map(([propertyName, property]) => [
            propertyName,
            { ...property, id: property?.id ?? unclaimedId([name, modelName, propertyName], propertyIds) },
          ]),
        ),
      },
    ]),
  )
  return { ...schema, id: schema.id ?? deriveSchemaId(name), models }
}

/**
 * The id derived from the names, or with a `2` after them, then a `3`, when another model or property
 * has it: it was renamed and this one has its old name. Adds the id to `claimed`.
 */
function unclaimedId(names: string[], claimed: Set<string>): string {
  let id = deriveSchemaId(...names)
  for (let n = 2; claimed.has(id); n++) id = deriveSchemaId(...names, String(n))
  claimed.add(id)
  return id
}

/** Whether the schema, a model or a property has no id. */
function needsIds(schema: LensSchema): boolean {
  return (
    !schema.id ||
    Object.values(schema.models).some(
      (model) => !model.id || Object.values(model.properties ?? {}).some((property) => !property?.id),
    )
  )
}

/** Whether {@link withSchemaIds} fills in any id: it needs `metadata.name` as well as a missing id. */
export const derivesIds = (schema: LensSchema): boolean => withSchemaIds(schema) !== schema

/**
 * The error for a sidecar written for another schema. `original` is the schema as the file has it,
 * so an id that {@link withSchemaIds} derived is named as derived rather than looking like a value
 * from the user's file.
 */
export function sidecarSchemaMismatch(sidecarSchemaId: string, original: LensSchema, schema: LensSchema): TypeError {
  const actual = schema.id
    ? `${schema.id}${original.id ? '' : ' (derived from metadata.name)'}`
    : 'a schema with no id or metadata.name'
  return new TypeError(`The sidecar is for schema ${sidecarSchemaId}, not ${actual}`)
}
