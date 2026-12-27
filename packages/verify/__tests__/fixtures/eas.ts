import {
  attestationUid,
  encodeEasData,
  parseEasSchema,
  schemaUid,
  VERSION_SCHEMA_DEF,
} from '@seedprotocol/eas/lite'

import type { IndexerRow } from '../../src/eas/indexer.js'

export const ENDPOINT = 'https://eas.example.test/graphql'
export const ZERO_ADDRESS = `0x${'0'.repeat(40)}`
export const ZERO_UID = `0x${'0'.repeat(64)}`
/** EIP-55 checksummed, as easscan stores addresses. */
export const AUTHOR = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
export const OTHER = '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359'

export type EasRowFields = {
  /** Schema definition, e.g. `string title`. */
  definition?: string
  /** One value per schema field. */
  values?: unknown[]
  attester?: string
  refUID?: string
  time?: number
  timeCreated?: number
  revocationTime?: number
  expirationTime?: number
  revocable?: boolean
  bump?: number
}

/** A row whose `id` and `schemaId` are the uids of its own fields. */
export function easRow({
  definition = 'string title',
  values = ['Hello'],
  attester = AUTHOR,
  refUID = ZERO_UID,
  time = 1000,
  timeCreated = time,
  revocationTime = 0,
  expirationTime = 0,
  revocable = true,
  bump = 0,
}: EasRowFields = {}): IndexerRow {
  const data = encodeEasData(
    definition,
    parseEasSchema(definition).map((field, i) => ({ ...field, value: values[i] })),
  )
  const schemaId = schemaUid(definition, ZERO_ADDRESS, true)
  const fields = { recipient: ZERO_ADDRESS, attester, time, expirationTime, revocable, refUID, data }
  return {
    ...fields,
    id: attestationUid({ schema: schemaId, ...fields }, bump),
    schemaId,
    schemaDefinition: definition,
    schemaResolver: ZERO_ADDRESS,
    schemaRevocable: true,
    timeCreated,
    revoked: revocationTime > 0,
    revocationTime,
  }
}

export const seedRow = (fields: EasRowFields = {}): IndexerRow =>
  easRow({ definition: 'bytes32 post', values: [ZERO_UID], revocable: false, ...fields })

export const versionRow = (seed: IndexerRow, fields: EasRowFields = {}): IndexerRow =>
  easRow({ definition: VERSION_SCHEMA_DEF, values: [seed.id], refUID: seed.id, ...fields })

export const propertyRow = (version: IndexerRow, fields: EasRowFields = {}): IndexerRow =>
  easRow({ refUID: version.id, ...fields })

/** A row as the indexer's GraphQL returns it. */
export const graphqlRow = ({ schemaDefinition, schemaResolver, schemaRevocable, ...row }: IndexerRow) => ({
  ...row,
  schema: { schema: schemaDefinition, resolver: schemaResolver, revocable: schemaRevocable },
})

type Body = {
  operationName: string
  variables: { where: { id?: { in: string[] }; refUID?: { in: string[] }; attester?: { equals: string } } }
}

/**
 * A `fetch` that answers `VerifyAttestations` and `VerifyChildren` from `rows`, filtering and
 * comparing case-sensitively as easscan does, newest `timeCreated` first with ties in `rows` order.
 * `ignoreFilters` returns every row, as a faulty indexer might.
 */
export function fakeEas(rows: IndexerRow[], { ignoreFilters = false } = {}) {
  const requests: Body[] = []
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Body
    requests.push(body)
    const { where } = body.variables
    if (body.operationName !== 'VerifyAttestations' && body.operationName !== 'VerifyChildren') {
      throw new Error(`unknown operation ${body.operationName}`)
    }
    const found = rows.filter(
      (row) =>
        ignoreFilters ||
        (body.operationName === 'VerifyAttestations'
          ? where.id!.in.includes(row.id)
          : where.refUID!.in.includes(row.refUID) && row.attester === where.attester!.equals),
    )
    found.sort((a, b) => b.timeCreated - a.timeCreated)
    return Response.json({ data: { attestations: found.map(graphqlRow) } })
  }
  return { fetch, requests }
}
