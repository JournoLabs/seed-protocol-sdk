import { type Io, ServiceError } from '../eas/indexer.js'
import { base64url, type DataItemHeader } from './dataItem.js'

// GraphQL has no signature type, so `signatureType` comes from the signature and owner lengths.
const QUERY = `query VerifyDataItem($id: ID!) {
  transaction(id: $id) { id signature owner { key } recipient anchor tags { name value } }
}`

function malformed(what: string): never {
  throw new ServiceError('gateway', `malformed gateway response: ${what}`)
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) malformed(`${name} is not an object`)
  return value as Record<string, unknown>
}

function string(value: unknown, name: string): string {
  return typeof value === 'string' ? value : malformed(`${name} is not a string`)
}

/** Unpadded base64url, in its one canonical spelling. */
function bytes(value: unknown, name: string): Uint8Array {
  const text = string(value, name)
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) malformed(`${name} is not base64url`)
  const decoded = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
  return base64url(decoded) === text ? decoded : malformed(`${name} is not base64url`)
}

/** A target or anchor: 32 bytes, or absent. */
function optionalWord(value: unknown, name: string): Uint8Array {
  const decoded = bytes(value ?? '', name)
  return decoded.length === 0 || decoded.length === 32 ? decoded : malformed(`${name} is not 32 bytes`)
}

/** ANS-104's limit on the tags of a data item. */
const MAX_TAGS = 128

function signatureTypeOf(signature: number, owner: number): number {
  if (signature === 65 && owner === 65) return 3
  if (signature === 64 && owner === 32) return 2
  if (signature === 512 && owner === 512) return 1
  return 0
}

function parseHeader(value: unknown, txId: string): DataItemHeader {
  const item = object(value, 'transaction')
  if (item.id !== txId) malformed('transaction has another id')
  const signature = bytes(item.signature, 'signature')
  const owner = bytes(object(item.owner, 'owner').key, 'owner.key')
  if (signature.length === 0 || owner.length === 0) malformed('signature or owner.key is empty')
  const signatureType = signatureTypeOf(signature.length, owner.length)
  // Other signature types (and L1 transactions) have other anchor lengths, and are never checked.
  const word = signatureType === 3 ? optionalWord : (v: unknown, name: string) => bytes(v ?? '', name)
  if (!Array.isArray(item.tags)) malformed('tags is not a list')
  if (item.tags.length > MAX_TAGS) malformed(`more than ${MAX_TAGS} tags`)
  return {
    signatureType,
    signature,
    owner,
    target: word(item.recipient, 'recipient'),
    anchor: word(item.anchor, 'anchor'),
    tags: item.tags.map((entry: unknown) => {
      const tag = object(entry, 'a tag')
      return { name: string(tag.name, 'a tag name'), value: string(tag.value, 'a tag value') }
    }),
  }
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** `path` on a gateway, throwing unless it answers 200: a 202 "Pending" or a 206 is not the content. */
async function get(gateway: string, path: string, { fetch, signal }: Io, init?: RequestInit): Promise<Response> {
  signal?.throwIfAborted()
  const response = await fetch(`${gateway.replace(/\/+$/, '')}${path}`, { ...init, signal })
  if (response.status !== 200) throw new ServiceError('gateway', `answered ${response.status}`)
  return response
}

function unanswered(what: string, problems: string[]): ServiceError {
  return new ServiceError('gateway', `${what}: ${problems.join('; ') || 'no gateway given'}`)
}

/**
 * The header of the data item `txId` from the first gateway whose GraphQL has it, or null when a
 * gateway answered and none has it (a new upload may not be indexed yet). The header is not checked:
 * see `checkDataItem`.
 * @throws ServiceError when no gateway gives a well-formed answer
 */
export async function readDataItemHeader(
  gateways: readonly string[],
  txId: string,
  io: Io,
): Promise<DataItemHeader | null> {
  const problems: string[] = []
  let answered = false
  for (const gateway of gateways) {
    try {
      const response = await get(gateway, '/graphql', io, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ operationName: 'VerifyDataItem', query: QUERY, variables: { id: txId } }),
      })
      const body = object(await response.json(), 'the body')
      if (body.errors !== undefined) malformed(`the query was refused: ${JSON.stringify(body.errors)}`)
      const { transaction } = object(body.data, 'data')
      if (transaction !== null) return parseHeader(transaction, txId)
      answered = true
    } catch (error) {
      problems.push(`${gateway}: ${reasonOf(error)}`)
    }
  }
  if (answered) return null
  throw unanswered(`no gateway answered for ${txId}`, problems)
}

/**
 * The bytes a gateway serves for `txId`, from the first that answers 200. They are not checked: see
 * `checkDataItem`.
 * @throws ServiceError when no gateway serves them
 */
export async function readBody(gateways: readonly string[], txId: string, io: Io): Promise<Uint8Array> {
  const problems: string[] = []
  for (const gateway of gateways) {
    try {
      const response = await get(gateway, `/raw/${encodeURIComponent(txId)}`, io)
      return new Uint8Array(await response.arrayBuffer())
    } catch (error) {
      problems.push(`${gateway}: ${reasonOf(error)}`)
    }
  }
  throw unanswered(`no gateway served ${txId}`, problems)
}
