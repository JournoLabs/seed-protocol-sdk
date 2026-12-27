import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

const src = (path: string) => resolve(__dirname, '..', path)

export default defineConfig({
  resolve: {
    // Workspace packages load from source, so tests run without a build and never a stale one.
    alias: [
      { find: /^@seedprotocol\/eas\/lite$/, replacement: src('eas/src/lite/index.ts') },
      // Tests only: links.test.ts holds normalizeArweaveLinks in step with rehostArweaveLinksInHtml.
      { find: /^@seedprotocol\/arweave$/, replacement: src('arweave/src/index.ts') },
      // Tests only: what query's source imports, for __tests__/trialPost.live.test.ts.
      { find: /^@seedprotocol\/eas$/, replacement: src('eas/src/index.ts') },
      { find: /^@seedprotocol\/eas\/node$/, replacement: src('eas/src/node/index.ts') },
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
