import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

// Workspace packages load from source, not from their gitignored dist (as in the root vite.config.js),
// so tests run without building them first and never run a stale build.
const src = (path: string) => resolve(__dirname, '..', path)

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@seedprotocol\/eas\/lite$/, replacement: src('eas/src/lite/index.ts') },
      { find: /^@seedprotocol\/eas$/, replacement: src('eas/src/index.ts') },
      { find: /^@seedprotocol\/eas\/node$/, replacement: src('eas/src/node/index.ts') },
      // __tests__/verifyLockStep.test.ts reads the same attestations through query and verify.
      { find: /^@seedprotocol\/verify$/, replacement: src('verify/src/index.ts') },
      { find: /^@seedprotocol\/arweave$/, replacement: src('arweave/src/index.ts') },
      { find: /^@seedprotocol\/arweave\/node$/, replacement: src('arweave/src/node/index.ts') },
      { find: /^@seedprotocol\/licensing$/, replacement: src('licensing/src/index.ts') },
      { find: /^@seedprotocol\/licensing\/catalog\/cc$/, replacement: src('licensing/src/catalog/cc/index.ts') },
      // @seedprotocol/eas's codegen imports these types as values (see packages/eas/vitest.config.ts)
      { find: '@graphql-typed-document-node/core', replacement: src('eas/src/shims/typed-document-node.js') },
    ],
  },
  test: {
    environment: 'node',
    include: ['__tests__/**/*.test.ts'],
    // No network in tests (see that file).
    setupFiles: ['../sdk/__tests__/test-utils/noNetwork.node.ts'],
  },
})
