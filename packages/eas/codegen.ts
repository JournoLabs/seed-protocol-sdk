import type { CodegenConfig } from '@graphql-codegen/cli'

const config: CodegenConfig = {
  overwrite: true,
  schema: [
    {
      'https://optimism-sepolia.easscan.org/graphql': {
        headers: {},
      },
    },
  ],
  documents: 'src/**/*.{ts,tsx}',
  generates: {
    'src/graphql/gql/': {
      preset: 'client',
      // Type-only imports, so the output loads as plain ESM (vitest runs it from source).
      config: { useTypeImports: true },
      plugins: [],
    },
    // The client preset emits only the types its operations use (since client-preset 7). The
    // package exports schema types (Attestation, Schema, SchemaWhereInput), so they come from the
    // typescript plugin, configured to match the types client-preset 5 emitted.
    'src/graphql/gql/schema.ts': {
      config: { useTypeImports: true, inputMaybeValue: 'T | null | undefined' },
      plugins: ['typescript'],
    },
    '../../graphql.schema.json': {
      plugins: ['introspection'],
    },
  },
}

export default config
