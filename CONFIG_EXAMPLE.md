# Configuration Example for Seed Protocol SDK

After removing the config files, SDK users need to pass configuration values when initializing the client. Here are examples of how to do this:

## Current Implementation

The SDK currently accepts configuration through `client.init()`. Here's the basic structure:

```typescript
import { client } from '@seedprotocol/sdk'

await client.init({
  config: {
    endpoints: { filePaths: '/files', files: '.seed' }, // optional on Node when filesDir is set
    models: {
      // Your model definitions
    },
    filesDir: '.seed' // Directory where .seed data is stored
  },
  addresses: { owned: ['0x...'], watched: [] } // or legacy `['0x...']` (owned only)
})
```

## Schema File

You can load a schema from a JSON file on init by passing `schemaFile`:

```typescript
await client.init({
  config: {
    endpoints: { filePaths: '...', files: '.seed' },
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
    endpoints: { filePaths: '/files', files: '.seed' },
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
    endpoints: { filePaths: '/files', files: '.seed' },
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
    endpoints: { filePaths: '/files', files: '.seed' },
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
    endpoints: { filePaths: '/files', files: '.seed' },
    models: { /* ... */ },
    filesDir: '.seed' // Virtual path in OPFS
  },
  addresses: ['0x...']
})
```

## Migration from Config Files

If you were previously using config files (which have been removed from the SDK), here's how to migrate:

### Before (using config files):
```typescript
// Config was automatically loaded from SDK internal config files
await client.init({
  config: { /* ... */ },
  addresses: ['0x...']
})
```

### After (manual configuration):
```typescript
await client.init({
  config: {
    // ... your existing config
    filesDir: '.seed',
    endpoints: { filePaths: '/files', files: '.seed' }, // optional on Node when filesDir is set
    dbConfig: {
      dbUrl: '.seed/db/seed.db',      // Previously: `${dotSeedDir}/db/seed.db`
      outDir: '.seed/db'               // Previously: `${dotSeedDir}/db`
    }
  },
  addresses: ['0x...']
})
```

## Notes

- All `dbConfig` properties are optional. If not provided, sensible defaults are used based on `filesDir`.
- The `dbUrl` is a relative or absolute path, or a `file:` URL. `init` fails for `:memory:` and for other URLs, such as `libsql://`.
- The SDK will create directories automatically if they don't exist.
- For production deployments, use absolute paths for `dbUrl` to avoid path resolution issues.

