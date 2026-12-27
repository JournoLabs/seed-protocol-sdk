# Configuration Example for Seed Protocol SDK

Configuration is passed to `client.init()`. Every field of `config` is optional:

```typescript
import { client } from '@seedprotocol/sdk'

await client.init({
  config: {
    models: {
      // Your model definitions
    },
    filesDir: '.seed' // Directory where .seed data is stored
  },
  addresses: { owned: ['0x...'], watched: [] } // or legacy `['0x...']` (owned only)
})
```

## Config Fields

| Field | What it sets |
|---|---|
| `filesDir` | Directory for the database and files: in OPFS in the browser, under `<cwd>/.seed` on Node when relative. Default `.seed`. |
| `dbConfig` | Where the Node database lives. See [Database Configuration](#database-configuration). |
| `schema` | The app's schema, as an object or a path to a JSON file. See [Schema](#schema). |
| `schemaFile` | Path to a schema JSON file to import. Ignored when `schema` is set. |
| `models` | Model instances by name, merged with the models loaded from the database. |
| `eas` | `{ chainId, indexerUrl }`: the EAS chain the SDK reads from. Default Optimism Sepolia, or `PublishConfig.chain` when `@seedprotocol/publish` is initialized. It must match the publish chain. A chain in `EAS_CHAIN_DEPLOYMENTS` needs no `indexerUrl`. |
| `arweaveDomain` | Arweave gateway host. Default `arweave.net`. |
| `uploadApiBaseUrl` | Upload API origin, reported by `getResolvedSeedGatewayEndpoints()`. Publishing doesn't read it: pass `uploadApiBaseUrl` to `initPublish` or `PublishProvider` too. |
| `gateway` | How the gateway and the upload API are reached: plain HTTP (the default), an app-server proxy or a Hyper sidecar. See [GATEWAY_HYPER.md](docs/GATEWAY_HYPER.md). Its `preferredReadBaseUrls` lists gateways to read from first. |
| `blobSources` | Where to read files whose storage id isn't an Arweave transaction id, such as `ipfs://` ids. See [IPFS.md](docs/IPFS.md). |
| `entityCache` | `{ unloadGraceMs }`: how long an Item or ItemProperty that nothing holds stays cached, in ms. Default 60000. |
| `endpoints` | `{ filePaths, files }`, labels that both default to `filesDir`. Leave it out. |

## Schema

`schema` is applied on every init, so a changed schema adds and updates its models and properties. `init` rejects if it can't be read or applied. An object needs `metadata.name` and `models`:

```typescript
await client.init({
  config: {
    filesDir: '.seed',
    schema: {
      metadata: { name: 'Blog' },
      models: {
        Post: { properties: { title: { type: 'Text' } } },
      },
    },
  },
})
```

## Schema File

You can load a schema from a JSON file on init by passing `schemaFile`:

```typescript
await client.init({
  config: {
    filesDir: '.seed',
    schemaFile: 'schema.json',  // Path relative to project root (Node) or working dir (browser)
  },
  addresses: [],
})
```

- **Supported formats:** Minimal (`{ "name": "MySchema", "models": { ... } }`) or complete (`{ "$schema": "...", "metadata": { "name": "MySchema" }, "models": { ... } }`)
- **Path resolution:** Node = relative to `process.cwd()`; Browser = relative to working dir (OPFS)
- **Idempotent:** If the schema already exists in the database, it will not create duplicates

## Database Configuration

To customize database settings, you'll need to pass a `dbConfig` object. The `DbConfig` interface supports:

```typescript
interface DbConfig {
  dbUrl?: string      // File path or file: URL (defaults to seed.db in outDir)
  outDir?: string     // Directory for the SQLite file + applied SDK SQL migrations (defaults to `${filesDir}/db`)
}
```

SDK internal table migrations are prebuilt (`packages/sdk/src/db/drizzle`) and applied automatically on `prepareDb` (browser and Node). App domain schemas are defined in JSON and stored as data — they do not generate SQL migrations.

### Example: Custom Database Path

```typescript
import { client } from '@seedprotocol/sdk'

await client.init({
  config: {
    models: {
      Post: PostModel,
      User: UserModel
    },
    filesDir: '.seed',
    // Database configuration
    dbConfig: {
      dbUrl: '/custom/path/to/database.db',
      outDir: '.seed/db'
    }
  },
  addresses: ['0x1234...', '0x5678...']
})
```

### Example: Using File URLs (for libsql)

```typescript
await client.init({
  config: {
    models: { /* ... */ },
    filesDir: '.seed',
    dbConfig: {
      dbUrl: 'file:/absolute/path/to/database.db'
    }
  },
  addresses: ['0x...']
})
```

### Example: Minimal Configuration (uses defaults)

```typescript
await client.init({
  config: {
    models: { /* ... */ },
    filesDir: '.seed'
    // dbConfig is optional - defaults will be used:
    // - dbUrl: `${filesDir}/db/seed.db`
    // - outDir: `${filesDir}/db`
  },
  addresses: ['0x...']
})
```

## Querying the Database Directly

`BaseDb.getAppDb()` returns the Drizzle database that `client.init()` opened. It takes no configuration: the location comes from `dbConfig` and `filesDir`. Call it after `init` resolves; before the first `init` it throws.

```typescript
import { BaseDb, client, seeds } from '@seedprotocol/sdk'

await client.init({
  config: {
    filesDir: '.seed',
    dbConfig: { dbUrl: '.seed/db/seed.db' } // or 'file:.seed/db/seed.db'
  },
  addresses: []
})

const db = BaseDb.getAppDb()
const rows = await db.select().from(seeds)
```

## Browser Environment

In browser environments, the database is automatically configured using OPFS (Origin Private File System). The `filesDir` option still applies, but database paths are handled internally.

```typescript
// Browser - same API, but dbConfig.dbUrl is not used
await client.init({
  config: {
    models: { /* ... */ },
    filesDir: '.seed' // Virtual path in OPFS
  },
  addresses: ['0x...']
})
```

## Notes

- All `dbConfig` properties are optional. If not provided, sensible defaults are used based on `filesDir`.
- The `dbUrl` is a relative or absolute path, or a `file:` URL. `init` fails for `:memory:` and for other URLs, such as `libsql://`.
- The SDK will create directories automatically if they don't exist.
- For production deployments, use absolute paths for `dbUrl` to avoid path resolution issues.

