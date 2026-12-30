# Changelog

All notable changes to this package are documented in this file.

## 0.8.7 (2026-12-30)

- `@modelcontextprotocol/sdk` is pinned to 1.32.3. It was 1.32.2. Its messages for protocol validation errors are shorter and may not list every invalid item.

## 0.8.6 (2026-12-27)

### Commits

#### Other

- query: read field rules from @seedprotocol/eas/lite (0957e5b3)

## 0.8.5 (2026-12-11)

#### Breaking

- **Breaking:** Requires Node 22.12 or later. `engines.node` is `>=22.12.0`; it was `>=20.18.1`. Node 20 reached end of life in April 2026.

- `list_seeds` reads the Seed list once per page. It read it a second time after every full page to decide whether to say "More may follow".
- `zod` is `^4.6.7`, so installs get the fix for GHSA-mrhx-c7xc-m3w5 (memory exhaustion validating oversized constrained collections). It was `^4.6.5`.

### Commits

#### Fixes

- query: queryBySchema reports hasMore; list_seeds reads the Seed list once per page (37b47031)
- query: list_seeds shows no Seed twice; alias skipped only when an alias in every snapshot (915b91c5)
- list_seeds reads one extra row instead of a second page (67b102b1)

## 0.8.4 (2026-12-05)

- The on-disk read cache goes to `seed-mcp` in the OS user cache folder when `CACHE_DIR` is unset (`~/Library/Caches` on macOS, `$XDG_CACHE_HOME` or `~/.cache` on Linux, `%LOCALAPPDATA%` on Windows), not `./cache` in the working directory, which under the Claude Code plugin is the user's project. Set `CACHE_DIR` to keep the old place. This applies to the `seed-mcp` binary, so the plugin too; code that calls `createSeedMcpServer`, `createSeedMcpHttpHandler` or `createSeedMcpHttpServer` follows `@seedprotocol/query`'s `CACHE_DIR`, whose default is still `./cache`.
- `list_seeds` says "More may follow" only when one more item exists after the page. A page that ends exactly at the last item no longer offers a next page.
- `createSeedMcpHttpServer`, the `node:http` server `--http` runs, is exported from `@seedprotocol/mcp/node`, with `SeedMcpHttpServerOptions` (`path`, `trustProxy` and the handler's options).
- The README's Claude Desktop and `claude mcp add` examples set `EAS_CHAIN_ID=11155420` (OP Sepolia). They had `10`, Optimism mainnet, which has no Seed contracts.

### Commits

#### Fixes

- publish: recognise restored repeating errors in the built package (98cc540c)
- cache in the user cache folder, probe before offering a next page, export the Node server (bf11ac27)

#### Other

- put the source: 'local' note back with the handler options (bc927796)

## 0.8.3 (2026-11-23)

- First version. `seed-mcp` runs an MCP server on stdio with four read-only tools over published Seed Protocol content: `list_seeds`, `get_seed`, `get_changelog` and `get_provenance`. `--attester` (or `SEED_MCP_ATTESTERS`) limits it to a publication's attesters. `createSeedMcpServer` builds the same server for any MCP transport.
- `seed-mcp --http` serves the same tools over Streamable HTTP at `/mcp`, for hosted connectors such as claude.ai and ChatGPT. It is stateless, answers with JSON, refuses browser origins not given with `--allowed-origin`, and limits each client address to `--rate-limit` requests per minute (default 120). `createSeedMcpHttpHandler` is the same endpoint as a web-standard `(Request) => Promise<Response>` handler for any HTTP server.
- A Claude Code plugin in `plugins/seed-protocol/`, installed with `/plugin marketplace add JournoLabs/seed-protocol-sdk` and `/plugin install seed-protocol@seed-protocol`, starts this server and adds the `reading-seed-records` skill, which tells an agent how to read and cite Seed records. The README covers Claude Desktop, Hermes, claude.ai and ChatGPT.

### Commits

#### Features

- serve the read-only tools over Streamable HTTP (ae7313de)
- read-only MCP server over published Seed content (bdbbbd6c)

#### Other

- install the Seed MCP server in Claude, Hermes, claude.ai and ChatGPT (6ae49f7d)
