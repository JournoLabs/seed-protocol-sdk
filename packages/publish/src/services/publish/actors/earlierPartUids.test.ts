import { describe, expect, mock, spyOn, test } from 'bun:test'
import { encodeAbiParameters, encodeEventTopics, zeroAddress } from 'viem'
import { easAbi } from '../../../helpers/abi/eas'

/**
 * Batch 18 item 6 (D67): the uids of the parts of a run that an earlier try recorded, read from
 * their attempt rows; a row from before the column existed is read from its receipt.
 */
const realSdk = await import('@seedprotocol/sdk')
const realConfig = await import('../../../config')
const realChainClient = await import('../../../helpers/chainClient')

const EAS = '0x00000000000000000000000000000000000000ea' as `0x${string}`
const ATTESTER = '0x00000000000000000000000000000000000000bb' as `0x${string}`
const ZERO = `0x${'0'.repeat(64)}`
const h = (c: string) => `0x${c.repeat(64)}` as `0x${string}`
const SCHEMA_SEED = h('1')
const SCHEMA_VERSION = h('2')
const SCHEMA_TITLE = h('3')

type Row = {
  id: string
  txHash: string | null
  attestationUids: string | null
  requests: string
  attester: string
  seedLocalId?: string
  status?: string
  step?: string
  createdAt?: number
}
let rows: Row[] = []
/** publish_attempts rows by the decimal nonce key they sent under. */
let rowsByKey = new Map<string, Row[]>()
const receiptsRead: string[] = []
/** Tx hashes whose receipt read fails. */
const unreadableReceipts = new Set<string>()
const attested = (schemaUID: `0x${string}`, uid: `0x${string}`) => ({
  address: EAS,
  topics: encodeEventTopics({ abi: easAbi, eventName: 'Attested', args: { recipient: zeroAddress, attester: ATTESTER, schemaUID } }),
  data: encodeAbiParameters([{ type: 'bytes32' }], [uid]),
})

mock.module('@seedprotocol/sdk', () => ({
  ...realSdk,
  findRecordedPublishParts: async () => rows,
  findPublishAttemptsByNonceKey: async (key: string) => rowsByKey.get(key) ?? [],
}))
mock.module('../../../config', () => ({ ...realConfig, getPublishConfig: () => ({ easContractAddress: EAS }) }))
mock.module('../../../helpers/chainClient', () => ({
  ...realChainClient,
  waitForPublishReceipt: async (hash: string) => {
    receiptsRead.push(hash)
    if (unreadableReceipts.has(hash)) throw new Error('rpc unreachable')
    return {
      logs: [attested(SCHEMA_SEED, h('a')), attested(SCHEMA_VERSION, h('b')), attested(SCHEMA_TITLE, h('c'))],
    }
  },
}))

const { earlierPartUids } = await import('./earlierPartUids')
const { publishNonceKey } = await import('../../../helpers/pinnedNonce')

/** earlierPartUids for run `publishRunId` of item post0001, under `nonceKey` when given. */
const uidsOf = (publishRunId: string | undefined, thisTry: Set<string>, nonceKey?: string) =>
  earlierPartUids({ publishRunId, nonceKey, item: { seedLocalId: 'post0001' } }, thisTry)

const sentRequests = JSON.stringify([
  {
    localId: 'post0001',
    seedUid: ZERO,
    seedSchemaUid: SCHEMA_SEED,
    versionUid: ZERO,
    versionSchemaUid: SCHEMA_VERSION,
    listOfAttestations: [{ schema: SCHEMA_TITLE, data: [{ expirationTime: '0', value: '0', data: '0x' }], _propertyName: 'title' }],
  },
])

describe('earlierPartUids', () => {
  test('reads the uids a part stored, in the order the parts recorded', async () => {
    rows = [
      { id: 'p1', txHash: h('7'), attestationUids: JSON.stringify([h('1'), h('2')]), requests: sentRequests, attester: ATTESTER },
      { id: 'p2', txHash: h('8'), attestationUids: JSON.stringify([h('3')]), requests: sentRequests, attester: ATTESTER },
    ]
    receiptsRead.length = 0
    expect(await uidsOf('run-1', new Set())).toEqual([h('1'), h('2'), h('3')])
    expect(receiptsRead).toEqual([])
  })

  test('leaves out the parts this try recorded', async () => {
    rows = [
      { id: 'p1', txHash: h('7'), attestationUids: JSON.stringify([h('1')]), requests: sentRequests, attester: ATTESTER },
      { id: 'p2', txHash: h('8'), attestationUids: JSON.stringify([h('3')]), requests: sentRequests, attester: ATTESTER },
    ]
    expect(await uidsOf('run-1', new Set(['p2']))).toEqual([h('1')])
  })

  test('a row recorded before the column existed is read from its receipt by tx_hash', async () => {
    rows = [{ id: 'old', txHash: h('7'), attestationUids: null, requests: sentRequests, attester: ATTESTER }]
    receiptsRead.length = 0
    expect(await uidsOf('run-1', new Set())).toEqual([h('a'), h('b'), h('c')])
    expect(receiptsRead).toEqual([h('7')])
  })

  test('a row whose stored uids are corrupt is read from its receipt and the other parts stay', async () => {
    rows = [
      { id: 'p1', txHash: h('7'), attestationUids: JSON.stringify([h('1')]), requests: sentRequests, attester: ATTESTER },
      { id: 'bad', txHash: h('8'), attestationUids: '{not json', requests: sentRequests, attester: ATTESTER },
    ]
    expect(await uidsOf('run-1', new Set())).toEqual([h('1'), h('a'), h('b'), h('c')])
  })

  test('a part whose receipt can not be read warns, naming its attempt row and tx hash, and the other parts stay', async () => {
    rows = [
      { id: 'p1', txHash: h('7'), attestationUids: JSON.stringify([h('1')]), requests: sentRequests, attester: ATTESTER },
      { id: 'lost', txHash: h('8'), attestationUids: null, requests: sentRequests, attester: ATTESTER },
      { id: 'p3', txHash: h('9'), attestationUids: JSON.stringify([h('3')]), requests: sentRequests, attester: ATTESTER },
    ]
    unreadableReceipts.add(h('8'))
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await uidsOf('run-1', new Set())).toEqual([h('1'), h('3')])
      const text = warn.mock.calls.map((c) => c.map(String).join(' ')).join('\n')
      expect(text).toContain('lost')
      expect(text).toContain(h('8'))
      expect(text).toContain('onPublished')
    } finally {
      warn.mockRestore()
      unreadableReceipts.clear()
    }
  })

  test('a row with neither stored uids nor a transaction adds nothing, and does not throw', async () => {
    rows = [{ id: 'old', txHash: null, attestationUids: null, requests: sentRequests, attester: ATTESTER }]
    expect(await uidsOf('run-1', new Set())).toEqual([])
  })

  test('is empty without a run id', async () => {
    rows = [{ id: 'p1', txHash: h('7'), attestationUids: JSON.stringify([h('1')]), requests: sentRequests, attester: ATTESTER }]
    expect(await uidsOf(undefined, new Set())).toEqual([])
  })

  test("a host nonceKey's recorded parts count whichever run sent them, each once", async () => {
    const part = (id: string, uids: string[], createdAt: number, extra: Partial<Row> = {}): Row => ({
      id,
      txHash: h('7'),
      attestationUids: JSON.stringify(uids),
      requests: sentRequests,
      attester: ATTESTER,
      seedLocalId: 'post0001',
      status: 'recorded',
      step: 'multiPublish',
      createdAt,
      ...extra,
    })
    // Part 1 by a run that was stopped, part 2 by this run's earlier try, part 3 by this try.
    const p1 = part('p1', [h('1')], 1)
    const p2 = part('p2', [h('2')], 2)
    const p3 = part('p3', [h('3')], 3)
    rows = [p2, p3]
    rowsByKey = new Map([
      [publishNonceKey('job-1', 1).toString(), [p1, part('other', [h('9')], 1, { seedLocalId: 'another1' })]],
      [publishNonceKey('job-1', 2).toString(), [p2]],
      [publishNonceKey('job-1', 3).toString(), [p3]],
    ])
    expect(await uidsOf('run-1', new Set(['p3']), 'job-1')).toEqual([h('1'), h('2')])
    // Without the key only the run's own parts count.
    expect(await uidsOf('run-1', new Set(['p3']))).toEqual([h('2')])
    rowsByKey = new Map()
  })
})
