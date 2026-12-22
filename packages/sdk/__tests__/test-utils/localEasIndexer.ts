/**
 * Answers requests to the SDK's default EAS indexer inside the test process, so tests run on the
 * default endpoint without depending on easscan. Item saves and model init look schemas up there in
 * most SDK tests.
 *
 * It wraps `fetch`, which `createEasGraphQLClient` resolves on every request, rather than starting
 * a server: Node and the browser share it, tests keep the production endpoint, and test files that
 * run in parallel share nothing.
 *
 * It holds REGISTERED_SCHEMAS and no attestations: `schemata` filtered by `id: { equals | in }`
 * answers from that list, `attestations` answers with an empty list. Any other request fails the
 * test that sent it. A test that needs other rows configures `BaseEasClient` with its own client.
 *
 * Installed by the noNetwork.*.ts setup files, after the network guard, and by the multi-tab
 * test's tab.ts, a page the setup files don't run in. Runtime-neutral: no Node or DOM imports here.
 */
import { blockRequest, liveNetworkAllowed } from './networkGuard'

/** Optimism Sepolia's indexer, the default in packages/eas/src/chains.ts. */
export const DEFAULT_EAS_INDEXER_URL = 'https://optimism-sepolia.easscan.org/graphql'

/**
 * Schemas registered on Optimism Sepolia that the tests look up, by definition. Every other
 * definition the tests use had no registration when this was recorded (2026-12-22).
 */
export const REGISTERED_SCHEMAS: Readonly<Record<string, string>> = {
  'bytes32 author': '0xd6ca0551b602026a9d255e305587fc66987b8e91baa5b878f4df59058bce32a7',
  'bytes32 feature_image': '0x085fc921a3295c3c34bbe8fb6f98177fde29b55b98eb7cebc9f5adfc446f1ce7',
  'bytes32 file': '0x9215fa8182c35e94a9201127f1067822ff2bc55323f0e889dba0bf39b0eda89e',
  'bytes32 html': '0x745173b1044be69150b650aeffc2f5c479f8695b0d260e7a2a3b6ece77798996',
  'bytes32 identity': '0xe75f4659c7ae605827da7df02a1151220c544484050b4e6273052ee7ee66e4a6',
  'bytes32 image': '0x5442a1004fe4152a06ed806367a989942f7051bad21bbed5b98d855509f79aed',
  'bytes32 post': '0x8fad85bc255f47ba00cdf83e0bb4b606ca1e703974ba0d8295241cbba04ce7d7',
  'bytes32 publication': '0xc539cdb610915e81620830cbee0eb976cab741cd2f4203db1144696bc137cb15',
  'bytes32 tag': '0x7d105b048bfc4c781474627045d2fb9008016018b3f2af686eef31ee6d1d5857',
  'bytes32 version': '0x13c0fd59d69dbce40501a41f8b37768d26dd2e2bb0cad64615334d84f7b9bdf6',
  'bytes32[] admin_identity_ids': '0x70f0880f8eb355a550a755862620305031366aee88156c9c6d30198548524f15',
  'bytes32[] tag_tag_ids': '0x8de5e6f85ac541616155061ecd62553938b94af9952ecdc68e7112e51d570d9b',
  'string alt': '0x7f4632e3ea77fc11b5157cb1f0b215a87be97b8e3abaf31dce4821112feafeaa',
  'string content': '0xe6c3d0ad47d7ff9e7e48591f26cd5583ac6701c31c91367ca3a4b295735e0370',
  'string description': '0x7876d5406011830fa45bdfb6c7751d94a3c1477538f6a98f2668c2ab2bf898cd',
  'string display_name': '0xd197b54111dc7589f24dd29c9affafa84ee91fe31c78aecde2c1a281fce6cbaf',
  'string name': '0x234dee4d3e6a625b4121e2042d6267058755e53a2ecc55555da51a1e6f06cc58',
  'string slug': '0x5e52b590c98c283ec28d4d5e1f740bfc5af4fb69ed9cdb7978980fa86a61fd20',
  'string storage_transaction_id': '0x55fdefb36fcbbaebeb7d6b41dc3a1a9666e4e42154267c889de064faa7ede517',
  'string summary': '0xbcf0e3d270a1ace6a2f77936c62ad60a836a89989564e896e4378fe10a9613b3',
  'string title': '0x1ea9eab5cdf2c82a2ca64c931932c0a10cf8a0ce50f9de4bcff1be2a5ca89ed7',
  'string uri': '0x5224b3c2579ca5a1f7dcbd3065e68334206d1350f7fa67fb45b34961ba0fae1a',
}

const INSTALLED = Symbol.for('seed.test.localEasIndexer')

/** The one list a query reads, with its alias: `itemSeeds: attestations(` or `schemata(`. */
const LIST_FIELD = /(?:(\w+)\s*:\s*)?\b(attestations|schemata)\s*\(/

type IdFilter = { equals?: string; in?: string[] }

function answer(body: unknown): Record<string, unknown[]> {
  const { query, variables } =
    typeof body === 'string' ? (JSON.parse(body) as { query?: string; variables?: { where?: { id?: IdFilter } } }) : {}
  const [, alias, field] = query?.match(LIST_FIELD) ?? []
  if (field === 'attestations') return { [alias ?? field]: [] }

  const where = variables?.where ?? {}
  const uids = where.id?.in ?? (where.id?.equals ? [where.id.equals] : undefined)
  if (field === 'schemata' && uids && Object.keys(where).length === 1) {
    const rows = Object.entries(REGISTERED_SCHEMAS)
      .filter(([, id]) => uids.includes(id))
      .map(([schema, id]) => ({ id, schema, schemaNames: [] }))
    return { [alias ?? field]: rows }
  }
  throw blockRequest(`EAS indexer request that localEasIndexer.ts doesn't answer: ${String(body)}`)
}

export function installLocalEasIndexer(): void {
  if (liveNetworkAllowed()) return
  const g = globalThis as Record<symbol, unknown>
  if (g[INSTALLED]) return
  g[INSTALLED] = true

  const realFetch = globalThis.fetch.bind(globalThis)
  globalThis.fetch = async function fetchWithLocalEas(input: RequestInfo | URL, init?: RequestInit) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url !== DEFAULT_EAS_INDEXER_URL) return realFetch(input, init)
    init?.signal?.throwIfAborted()
    return new Response(JSON.stringify({ data: answer(init?.body) }), {
      headers: { 'content-type': 'application/json' },
    })
  } as typeof fetch
}
