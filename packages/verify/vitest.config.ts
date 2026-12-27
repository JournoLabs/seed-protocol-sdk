import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // Workspace packages load from source, so tests run without a build and never a stale one.
    alias: [
      { find: /^@seedprotocol\/eas\/lite$/, replacement: resolve(__dirname, '../eas/src/lite/index.ts') },
      // Tests only: links.test.ts holds normalizeArweaveLinks in step with rehostArweaveLinksInHtml.
      { find: /^@seedprotocol\/arweave$/, replacement: resolve(__dirname, '../arweave/src/index.ts') },
    ],
  },
  test: {
    environment: 'node',
    include: ['__tests__/**/*.test.ts'],
    // No network in tests (see that file).
    setupFiles: ['../sdk/__tests__/test-utils/noNetwork.node.ts'],
  },
})
