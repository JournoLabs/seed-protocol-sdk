import type { CodegenConfig } from '@graphql-codegen/cli'

const config: CodegenConfig = {
  overwrite: true,
  // permagate.io is retired (see RETIRED_ARWEAVE_GATEWAYS). arweave.net, zigza.xyz and
  // ar.seedprotocol.io don't serve a schema codegen can load (2026-12-09).
  schema: [
    {
      'https://turbo-gateway.com/graphql': {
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
  },
}

export default config
