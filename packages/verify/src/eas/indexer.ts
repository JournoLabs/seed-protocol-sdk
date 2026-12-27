import { attestationUid, checksumAddresses, schemaUid } from '@seedprotocol/eas/lite'

/** An attestation as the EAS indexer gives it, with its schema's definition, resolver and revocable flag. */
export type IndexerRow = {
  id: string
  schemaId: string
  schemaDefinition: string
  schemaResolver: string
  schemaRevocable: boolean
  recipient: string
  attester: string
  /** Unix seconds. The uid is a hash of this, not of `timeCreated`. */
  time: number
  /** Unix seconds: when the indexer recorded the attestation. */
  timeCreated: number
  expirationTime: number
  revocable: boolean
  refUID: string
  /** ABI-encoded values, `0x` hex. */
  data: string
  revoked: boolean
  /** Unix seconds; 0 when not revoked. */
  revocationTime: number
}

export type Io = { fetch: typeof fetch; signal?: AbortSignal }

/** A request to EAS, an RPC or a gateway failed, so what depends on it could not be checked. */
export class ServiceError extends Error {
  readonly service: 'eas' | 'rpc' | 'gateway'

  constructor(service: 'eas' | 'rpc' | 'gateway', message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ServiceError'
    this.service = service
  }
}

const SELECTION = `
    id schemaId recipient attester time timeCreated expirationTime revocable refUID data revoked revocationTime
    schema { schema resolver revocable }
  `

/**
 * Newest `timeCreated` first, as query reads. Rows of one second come in the indexer's order, which
 * the current-attestation and Version picks don't depend on.
 */
const query = (operation: string): string =>
  `query ${operation}($where: AttestationWhereInput!) {
  attestations(where: $where, orderBy: [{ timeCreated: desc }]) {${SELECTION}}
}`

function malformed(what: string): never {
  throw new ServiceError('eas', `malformed EAS response: ${what}`)
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) malformed(`${name} is not an object`)
  return value as Record<string, unknown>
}

function string(from: Record<string, unknown>, field: string): string {
  const value = from[field]
  return typeof value === 'string' ? value : malformed(`${field} is not a string`)
}

function boolean(from: Record<string, unknown>, field: string): boolean {
  const value = from[field]
  return typeof value === 'boolean' ? value : malformed(`${field} is not a boolean`)
}

function seconds(from: Record<string, unknown>, field: string): number {
  const value = from[field]
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : malformed(`${field} is not a time in seconds`)
}

function parseRow(value: unknown): IndexerRow {
  const row = object(value, 'an attestation')
  const schema = object(row.schema, 'schema')
  return {
    id: string(row, 'id'),
    schemaId: string(row, 'schemaId'),
    schemaDefinition: string(schema, 'schema'),
    schemaResolver: string(schema, 'resolver'),
    schemaRevocable: boolean(schema, 'revocable'),
    recipient: string(row, 'recipient'),
    attester: string(row, 'attester'),
    time: seconds(row, 'time'),
    timeCreated: seconds(row, 'timeCreated'),
    expirationTime: seconds(row, 'expirationTime'),
    revocable: boolean(row, 'revocable'),
    refUID: string(row, 'refUID'),
    data: string(row, 'data'),
    revoked: boolean(row, 'revoked'),
    revocationTime: seconds(row, 'revocationTime'),
  }
}

async function request(
  endpoint: string,
  operationName: string,
  where: Record<string, unknown>,
  { fetch, signal }: Io,
): Promise<IndexerRow[]> {
  try {
    signal?.throwIfAborted()
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operationName, query: query(operationName), variables: { where } }),
      signal,
    })
    if (!response.ok) throw new ServiceError('eas', `EAS answered ${response.status}`)
    const body = object(await response.json(), 'the body')
    if (body.errors !== undefined) throw new ServiceError('eas', `EAS refused the query: ${JSON.stringify(body.errors)}`)
    const { attestations } = object(body.data, 'data')
    if (!Array.isArray(attestations)) malformed('attestations is not a list')
    return attestations.map(parseRow)
  } catch (error) {
    if (error instanceof ServiceError) throw error
    const reason = error instanceof Error ? error.message : String(error)
    throw new ServiceError('eas', `EAS request failed: ${reason}`, { cause: error })
  }
}

const lower = (hex: string): string => hex.toLowerCase()

/**
 * The attestations with these uids, newest first; a uid the indexer doesn't have is left out, as is
 * a row it returns that wasn't asked for. Rows are not checked: see {@link rowProblems}.
 * @throws ServiceError when the request fails or the answer is malformed
 */
export async function readAttestations(endpoint: string, uids: readonly string[], io: Io): Promise<IndexerRow[]> {
  if (uids.length === 0) return []
  const wanted = new Set(uids.map(lower))
  const rows = await request(endpoint, 'VerifyAttestations', { id: { in: [...wanted] } }, io)
  return rows.filter((row) => wanted.has(lower(row.id)))
}

/**
 * The attestations by `attester` that refer to one of `refUIDs`, newest first, revoked ones
 * included. Rows the indexer returns for another refUID or attester are left out. Rows are not
 * checked: see {@link rowProblems}.
 * @throws ServiceError when the request fails or the answer is malformed
 */
export async function readChildren(
  endpoint: string,
  refUIDs: readonly string[],
  attester: string,
  io: Io,
): Promise<IndexerRow[]> {
  if (refUIDs.length === 0) return []
  const wanted = new Set(refUIDs.map(lower))
  const where = {
    refUID: { in: [...wanted] },
    // easscan compares addresses case-sensitively and stores them checksummed.
    attester: { equals: checksumAddresses([attester])[0] ?? attester },
  }
  const rows = await request(endpoint, 'VerifyChildren', where, io)
  return rows.filter((row) => wanted.has(lower(row.refUID)) && lower(row.attester) === lower(attester))
}

/** The contract raises the collision bump only past identical attestations, so small values suffice. */
const MAX_BUMP = 7

/**
 * What doesn't match between a row's fields and its uids: empty when `row.id` is the uid of the
 * attestation's fields (with a collision bump of 0 to 7) and `row.schemaId` the uid of its schema.
 * `timeCreated`, `revoked` and `revocationTime` are in neither hash, so this doesn't check them.
 */
export function rowProblems(row: IndexerRow): string[] {
  const problems: string[] = []
  try {
    const fields = { ...row, schema: row.schemaId }
    let matches = false
    for (let bump = 0; bump <= MAX_BUMP && !matches; bump++) matches = attestationUid(fields, bump) === lower(row.id)
    if (!matches) problems.push(`uid ${row.id} is not the uid of this attestation's fields`)
  } catch (error) {
    problems.push(`uid ${row.id} can't be recomputed: ${(error as Error).message}`)
  }
  try {
    if (schemaUid(row.schemaDefinition, row.schemaResolver, row.schemaRevocable) !== lower(row.schemaId)) {
      problems.push(`schema uid ${row.schemaId} is not the uid of the schema "${row.schemaDefinition}"`)
    }
  } catch (error) {
    problems.push(`schema uid ${row.schemaId} can't be recomputed: ${(error as Error).message}`)
  }
  return problems
}
