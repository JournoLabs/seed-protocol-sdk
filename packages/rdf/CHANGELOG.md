# Changelog

All notable changes to this package are documented in this file.

## 0.8.7 (2026-12-30)

#### Features

- `previousNames` on a lens model: Seeds and List relations attested under a model's earlier names get the model's class and terms. Of a List attested under two names on one Version, the newest is stated.

#### Fixes

- A model or property without an `id` whose derived id another one in the file already has gets the id the SDK now gives it. Both used to get the same id, so terms for one applied to the other.

### Commits

#### Features

- query, eas, verify: read a renamed model under all its names (b6af2e1a)

#### Fixes

- sdk: a new model without an id under a renamed one's old name gets its own (80af2164)
- sdk: properties a schema file drops leave their model, and a rename beside an id-less property holds (1fde0031)

#### Other

- renaming a model with published items; accept ADR 0043 (70882aaa)

## 0.8.6 (2026-12-27)

### Commits

#### Other

- query: read field rules from @seedprotocol/eas/lite (0957e5b3)

## 0.8.5 (2026-12-11)

#### Breaking

- **Breaking:** Requires Node 22.12 or later. `engines.node` is `>=22.12.0`; it was `>=20.18.1`. Node 20 reached end of life in April 2026.

#### Fixes

- `SidecarReport.derivedIdsMismatch` is true when the ids were derived and any term in the sidecar is stale. It was true only when every term was, so a sidecar with one stale term and one current one got no warning. `seed-rdf check` says "Some terms are stale" instead of "Every term is stale". A sidecar with no terms is not a mismatch.

#### Other

- @noble/hashes 2 (from 1.8). Hashes, and the ids and UIDs built from them, are byte-identical. 2.x is ESM only.

### Commits

#### Fixes

- vite: derivedIdsMismatch is true when any term is stale (2dd4fb50)

## 0.8.4 (2026-12-05)

#### Breaking

- **Breaking (types):** `SidecarReport` has `derivedIdsMismatch`, true when the schema's ids were derived and every term in the sidecar is stale. `seed-rdf check` then says the SDK may have stored other ids for the schema and that they belong in the schema file.

#### Other

- `seed-rdf` prints its note that ids are derived only when it derived some. A schema with an `id`, models without ids and no `metadata.name` got the note although nothing could be derived.
- "The sidecar is for schema X, not Y" says "(derived from metadata.name)" after Y when the schema file has no id and Y was derived from its name. `checkSidecar`, `toShacl`, `compileLens` and the state graph's lens all throw it.
- A storage id that has a scheme (`ipfs://<cid>`) is the `seed:content` IRI as it is, not percent-encoded and without the `ar://` prefix it got (`ar://ipfs%3A%2F%2F<cid>`). `contentUrl` is called for Arweave transaction ids only.

### Commits

#### Fixes

- publish: recognise restored repeating errors in the built package (98cc540c)
- arweave, feed: read an ipfs:// storage id as a URI, not an Arweave id (cbf027bf)
- say when schema ids were derived, and what a fully stale sidecar means (fc63ae77)

## 0.8.3 (2026-11-23)

- `jsonLdScript(doc)` wraps a JSON-LD document in a `<script type="application/ld+json">` element for an HTML page, escaping `<`, `>`, `&` and U+2028/U+2029 so no value can end the element.
- A schema file without ids, such as the `seed.schema.json` the docs' tutorial writes, works with `seed-rdf`, `checkSidecar`, `syncSidecar`, `suggestTerms`, `sidecarContext`, `toShacl` and the state graph's lens. Missing schema, model and property ids are derived from `metadata.name` and the model and property names, as the SDK derives them when it loads the file, and `seed-rdf` notes that on stderr. `seed-rdf check` exited 2 with "has no id". The SDK keeps ids a stored schema already had, so the two differ when a file once carried other ids and then dropped them.
- The state graph links no seed for the all-zero `bytes32` either. It linked `0x00…00` as a seed.
- `seed-rdf` exits 3 with a one-line message on an unexpected error, such as `sync --write` to a sidecar it can't write. It printed a stack trace and exited 1, the code `check` uses for stale terms (an id no model or property in the schema has) and for terms that aren't an IRI or a name with a prefix in `@context`.

### Commits

#### Features

- feed: Markdown, llms.txt and JSON-LD script for agent-readable pages (7a4288ac)

#### Fixes

- vite: schema files without ids, rdf found after install, zero refs, exit 3 (d446e29e)

## 0.8.2 (2026-11-09)

- **Breaking:** `seed-rdf` reads `seed.schema.json` when `--schema` isn't given, and the sidecar defaults to `seed.schema.context.jsonld`. They were `seedSchema.json` and `seedSchema.context.jsonld`, names neither the SDK nor its docs use. Rename the files or pass `--schema`. The name is exported as `DEFAULT_SCHEMA_FILE`.
- `seedVocabulary(base)` throws a `TypeError` for a base without a trailing `/`, as `iriScheme` does. It wrote `{base}ns#` IRIs that didn't match the graph's.
- `suggestTerms` suggests `schema:associatedMedia` for an Html property named `html`, `body` or `content`. It suggested `schema:text`, whose range is Text, for a value that is a storage seed's IRI.
- The state graph links no seed for any unfilled reference slot (a non-zero relation value below 2^32). It skipped only `0x…20`, so `stateGraph` given another placeholder linked it as a seed.
- `engines.node` is `>=20.18.1`, the floor of its dependencies `@seedprotocol/eas` and `@seedprotocol/query`. It said `>=20.12.0`, where those dependencies don't install.

### Commits

#### Breaking

- archive, arweave, vite: archive /seed entry, bag format 2, raw reads, rdf defaults (ce7c0ca8)

#### Fixes

- query, eas: QueryModels typing, unfilled references, readSeedAtTime, uid case (d122f018)

## 0.8.1 (2026-11-04)

- New package. `exportSeeds(seedUids, { chainId })` reads seeds with `getSeedAttestations` from @seedprotocol/query and returns their state graph: each seed's values at its head Version, with IRIs minted from the on-chain schemas (`{base}c/{model}`, `{base}p/{easType}/{easName}`, `{base}eas/{chainId}/{uid}`). `toQuads` gives RDF/JS quads; `toNQuads`, `toTurtle` and `toJsonLd` write RDF 1.1 N-Quads, Turtle and JSON-LD 1.1. `seedVocabulary` gives the Seed vocabulary in Turtle. The base IRI defaults to `PROVISIONAL_BASE_IRI`, which isn't registered yet.
- New `lens` option on `exportSeeds` and `stateGraph`: `{ schema, sidecar }` maps models and properties, by id, to terms such as `schema:headline`, and types Numbers (`xsd:integer`, `xsd:decimal`, canonical `xsd:double`) and Dates (`xsd:dateTime`). `StateGraph.warnings` lists terms it couldn't use.
- `toShacl(lens)` writes SHACL 2017 shapes in Turtle for exports made with that lens: a `sh:NodeShape` per model targeting its class, and per property its predicate, `sh:datatype`, `sh:maxCount 1`, `sh:minCount 1` when `required`, and `rdf:List` checks for Lists.
- `sidecarContext(lens)` generates a type-scoped JSON-LD `@context` from the sidecar's `terms` and the schema's current names. `checkSidecar` lists stale terms (an id no model or property has), invalid terms (a term for an existing id that isn't an IRI or a name with a prefix in `@context`) and unmapped models and properties; `syncSidecar` regenerates `@context` and sets the new optional `schemaVersion`; `suggestTerms` drafts schema.org and dcterms terms for common names.
- An export with a lens includes a `prov:Activity` at `{base}export/{sha256}` with `prov:used <ni:///sha-256;…>`, the hash of the sidecar's `schemaId`, `terms` and `@context` as canonical JSON. The same sidecar always gives the same node; it has no time or agent.
- `exportSeeds` takes `asOf` (unix seconds) and exports what EAS held then, the same attestations as a reproducible archive bag with that `Seed-Bag-As-Of`. It reads EAS and refuses `source: 'local'`.
- The state graph has the seed's Version history: each live Version up to the head is a `seed:Version` with `prov:generatedAtTime`, `prov:wasAttributedTo` and `prov:wasRevisionOf` the Version before. Revoked Versions are left out.
- Properties are written in name order, so the same state gives the same bytes from every writer whatever order EAS returns attestations in.
- New `seed-rdf` bin: `seed-rdf check` (exits 1 on stale or invalid terms, as `checkSidecar` lists them, for CI), `seed-rdf sync [--write]` and `seed-rdf suggest [--write]`.
