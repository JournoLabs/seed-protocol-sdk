# 0043. A renamed model keeps its earlier names, and its items follow it locally

- **Status:** Proposed
- **Date:** 2026-12-28
- **Scope:** `@seedprotocol/sdk` (`db/write/definitions.ts`, `db/write/renameModelItems.ts`, `db/read/resolveModelRecord.ts`, `db/canonicalizeModelTypes.ts`, `events/item/syncDbWithEas.ts`, publish payload, schema files), `@seedprotocol/publish` (`ensureEasSchemas`), `@seedprotocol/eas`, `@seedprotocol/query`, `@seedprotocol/rdf`

## Context

A Seed is attested under an EAS schema named after its model (`bytes32 author`), and that can't
change. When `Author` becomes `Writer`, Seeds already published stay under `author` on EAS, for
every reader and every publisher.

Locally, `seeds.type` holds the EAS name of the item's model, and lists filter on it. It is not a
copy of the EAS schema: ADR 0008 already has sync and init store `html_page` for a Seed that an
older SDK published under `htmlpage`. The attested schema is in `seeds.schema_uid`, which publish
uses for a new Version of a published item.

Three things need the earlier name after a rename: sync, which asks EAS for schemas by model name;
matching a Seed from EAS to its model; and List relations to the model, whose EAS name contains it
(`author_author_ids`).

## Decision

**A model has a list of earlier names.** `previousNames` on the model in the schema file, and
`models.previous_names` (JSON) in the database. A rename adds the old name to both, and removes the
new name when it was in the list, so renaming back works. The database holds the union of what
files declare and what it saw renamed. A name in the list is retired: it still belongs to the model.

A schema file that renames a model by `id` without `previousNames` is applied, the database records
the name, and one console warning gives the line to add. Without that line a new device can't know
the name.

**A rename moves every item's local type.** Drafts, published and synced items all get the new
name in `seeds.type`, `versions.seed_type` and `metadata.model_type`, in the rename's transaction.
A published item, or one being published, keeps `schema_uid`; when the row has none it is computed
from the old name first (`seedSchemaUid('bytes32 author')`). Drafts drop theirs, as before.

**Names from EAS match current and earlier names.** The tightest tier wins (ADR 0009), each name at
the model's level. Within a tier a current name beats an earlier one. Sync and init's
`canonicalizeModelTypes` store the model's current type for a match on an earlier name.

**Publish follows the Seed.** A new Version of a published item stays under the Seed's schema, and
the new name's model schema isn't required for it. New items publish under the new name. A List
relation to a renamed model publishes under the new name (`author_writer_ids`) and is read under
any of the target's names, the newest attestation winning.

**A retired name can't be reused in its schema.** `Model.create` and a rename to it fail with an
error naming the model that has it, and so does a schema file that lists a name both as a model and
in `previousNames`. A file that adds the name without declaring the conflict is applied with a
warning, since init must not fail on a device's own history; the new model then takes the name.

**A rename is an edit.** `saveNewVersion()` after only a rename writes a version file.

`ModelRenameError` and the warning about items left behind, neither released, are removed.

## Consequences

- List reads (`Item.all`, `useItems`, the live queries) need no change, and neither does code
  written later that filters by type.
- `seeds.type` is no longer enough to tell which EAS schema a Seed is under. `schema_uid` is.
- Databases that applied a file rename before this are repaired when the file declares
  `previousNames`: init moves the old types.
- Two models that shared a name over time in one schema can't be told apart on EAS, which is why a
  retired name isn't reusable. Across schemas the limit in ADR 0006 stays.
- Readers without the schema file, and SDKs older than this, see the old and the new name as two
  models. Older SDKs keep `previousNames` in files they rewrite, but don't act on it.
- A rename costs one more EAS schema: `bytes32 writer`, and one per List relation to the model.

## Alternatives considered

- **Published items keep their local type; every list reads all of the model's names.** Closest to
  how EAS stores them, and `seeds.type` keeps naming the attested schema. But each place that
  filters or resolves by type needs the list (at least `getItems`, `getItemData`, react's
  `useItems` and `useItemProperties`, the local query source and the outbox name moves), one missed
  place hides published items without an error, and ADR 0008's rewriting of old types would need an
  exception.
- **A second `models` row for the old name, pointing at the new one.** Lookups by name keep working,
  but a model's properties, id and schema link exist once: the row would copy them or every reader
  would follow the pointer. The schema file would need two entries for one id.
- **Earlier names only in the schema file.** A file edited by hand often won't declare them, and the
  device that saw the rename would lose track of its own items.
- **Attesting published items again under the new name.** New Seeds with new uids, which breaks
  links to the old ones.
