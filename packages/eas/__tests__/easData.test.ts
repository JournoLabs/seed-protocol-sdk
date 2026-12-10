import { describe, expect, it } from 'vitest'
import {
  decodeEasData,
  EasDataError,
  EasSchemaError,
  encodeEasData,
  parseEasSchema,
  UnsupportedEasTypeError,
  type EasDataField,
} from '../src/easData.js'
import { NO_EXPIRATION } from '../src/constants.js'
import vectorFile from './fixtures/easDataVectors.json'

// Vectors written by eas-sdk 2.10.0's SchemaEncoder (see the file's `generator` and `script`).
interface Vector {
  definition: string
  fields: unknown
  note?: string
  encoded?: string
  decoded?: unknown
  throws?: string
  decodeThrows?: string
}

const untag = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(untag)
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (typeof o.$bigint === 'string') return BigInt(o.$bigint)
    if (typeof o.$bytes === 'string') return Uint8Array.from(Buffer.from(o.$bytes.slice(2), 'hex'))
    if (o.$undefined === true) return undefined
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, untag(x)]))
  }
  return v
}

const vectors = (vectorFile as { vectors: Vector[] }).vectors.map((v) => ({
  ...v,
  fields: untag(v.fields) as EasDataField[],
  decoded: untag(v.decoded) as { name: string; value: unknown }[] | undefined,
}))

const UNSUPPORTED = new Set(['tuple', 'nested array', 'fixed array', 'ipfsHash type'])
const UNPAIRED = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

/**
 * Where we refuse what eas-sdk accepts, on purpose (ADR 0041): non-boolean `bool` values, strings
 * with an unpaired surrogate (eas-sdk writes data it can't decode), and types we don't support.
 */
function deviation(v: (typeof vectors)[number]): 'bool' | 'surrogate' | 'unsupported' | undefined {
  if (v.note && UNSUPPORTED.has(v.note)) return 'unsupported'
  if (v.throws) return undefined
  const values = v.fields.flatMap((f) => (Array.isArray(f.value) ? f.value : [f.value]))
  if (v.fields.some((f) => f.type === 'bool' && typeof f.value !== 'boolean')) return 'bool'
  if (values.some((x) => typeof x === 'string' && UNPAIRED.test(x))) return 'surrogate'
  return undefined
}

describe('encodeEasData and decodeEasData match eas-sdk', () => {
  it('has the vectors', () => {
    expect(vectors.length).toBeGreaterThan(300)
  })

  const matching = vectors.filter((v) => !deviation(v))

  it.each(matching.filter((v) => v.encoded).map((v, i) => [i, v.definition.slice(0, 60), v] as const))(
    'encodes like eas-sdk (%i: %s)',
    (_i, _d, v) => {
      expect(encodeEasData(v.definition, v.fields)).toBe(v.encoded)
    },
  )

  it.each(matching.filter((v) => v.encoded).map((v, i) => [i, v.definition.slice(0, 60), v] as const))(
    'decodes like eas-sdk (%i: %s)',
    (_i, _d, v) => {
      const decoded = decodeEasData(v.definition, v.encoded!)
      expect(decoded.map(({ name, value }) => ({ name, value }))).toEqual(v.decoded)
    },
  )

  it.each(matching.filter((v) => v.throws).map((v, i) => [i, `${v.definition.slice(0, 30)}: ${v.throws}`, v] as const))(
    'refuses what eas-sdk refuses (%i: %s)',
    (_i, _d, v) => {
      expect(() => encodeEasData(v.definition, v.fields)).toThrow(Error)
    },
  )
})

describe('where encodeEasData is stricter than eas-sdk', () => {
  const byKind = (kind: string) => vectors.filter((v) => deviation(v) === kind)

  it('refuses a bool that is not true or false', () => {
    const cases = byKind('bool')
    expect(cases.map((v) => v.fields[0]!.value)).toEqual(['true', 'false', 'yes', '', 0, 1, null])
    for (const v of cases) {
      expect(() => encodeEasData(v.definition, v.fields)).toThrow(/Can't encode v as bool: expected true or false/)
    }
  })

  it('refuses a string with an unpaired surrogate', () => {
    const cases = byKind('surrogate')
    expect(cases).toHaveLength(1)
    expect(() => encodeEasData(cases[0]!.definition, cases[0]!.fields)).toThrow(/unpaired surrogate/)
    expect(() => encodeEasData('bytes32 id', [{ name: 'id', type: 'bytes32', value: 'a\uD800' }])).toThrow(
      /unpaired surrogate/,
    )
  })

  it('refuses tuples, nested and fixed-size arrays and ipfsHash', () => {
    const cases = byKind('unsupported')
    expect(cases).toHaveLength(4)
    for (const v of cases) {
      expect(() => encodeEasData(v.definition, v.fields)).toThrow(UnsupportedEasTypeError)
      expect(() => decodeEasData(v.definition, '0x')).toThrow(UnsupportedEasTypeError)
    }
  })
})

describe('parseEasSchema', () => {
  it('normalises uint and int to their 256-bit types', () => {
    expect(parseEasSchema('uint a, int b,bytes32[] c')).toEqual([
      { name: 'a', type: 'uint256' },
      { name: 'b', type: 'int256' },
      { name: 'c', type: 'bytes32[]' },
    ])
  })

  it('reads an empty definition as no fields', () => {
    expect(parseEasSchema('')).toEqual([])
    expect(encodeEasData('', [])).toBe('0x')
  })

  it('refuses fields without a name, bad names and unknown types', () => {
    expect(() => parseEasSchema('string')).toThrow(EasSchemaError)
    expect(() => parseEasSchema('string 1a')).toThrow(EasSchemaError)
    expect(() => parseEasSchema('string a b')).toThrow(EasSchemaError)
    expect(() => parseEasSchema('uint07 a')).toThrow(EasSchemaError)
    expect(() => parseEasSchema('bytes0 a')).toThrow(EasSchemaError)
  })
})

describe('errors name the field', () => {
  it('on encode', () => {
    try {
      encodeEasData('string title,uint64 at', [
        { name: 'title', type: 'string', value: 'x' },
        { name: 'at', type: 'uint64', value: -1 },
      ])
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(EasDataError)
      expect((e as EasDataError).field).toBe('at')
      expect((e as Error).message).toBe("Can't encode at as uint64: -1 is out of range")
    }
  })

  it('on decode', () => {
    const data = encodeEasData('string title', [{ name: 'title', type: 'string', value: 'hello' }])
    expect(() => decodeEasData('string title', data.slice(0, -64))).toThrow(/Can't decode title: data ends/)
  })
})

describe('decodeEasData on malformed data', () => {
  const word = (n: bigint | number) => BigInt(n).toString(16).padStart(64, '0')

  it('ignores bits above an integer type, as eas-sdk does', () => {
    expect(decodeEasData('uint8 n', `0x${word(0x1ff)}`)[0]!.value).toBe(0xffn)
    expect(decodeEasData('int8 n', `0x${word(0x180)}`)[0]!.value).toBe(-128n)
  })

  it('reads any non-zero bool word as true', () => {
    expect(decodeEasData('bool b', `0x${word(2)}`)[0]!.value).toBe(true)
  })

  it('refuses an address word with bits above 160', () => {
    expect(() => decodeEasData('address a', `0x${word(1n << 160n)}`)).toThrow(/bits set above 160/)
  })

  it('refuses offsets and lengths past the end', () => {
    expect(() => decodeEasData('string s', `0x${word(1000)}`)).toThrow(/past the end/)
    expect(() => decodeEasData('bytes32[] ids', `0x${word(32)}${word(5)}${word(1)}`)).toThrow(/data ends/)
  })

  it('refuses a string that is not UTF-8', () => {
    expect(() => decodeEasData('string s', `0x${word(32)}${word(1)}${'ff'.padEnd(64, '0')}`)).toThrow(/not valid UTF-8/)
  })

  it('refuses data that is not hex', () => {
    expect(() => decodeEasData('string s', 'abc')).toThrow(EasDataError)
  })
})

describe('arrays of dynamic values', () => {
  it('round-trip strings and bytes inside arrays next to other fields', () => {
    const fields: EasDataField[] = [
      { name: 'id', type: 'bytes32', value: 'local-id' },
      { name: 'tags', type: 'string[]', value: ['a', '', 'é'.repeat(40)] },
      { name: 'blobs', type: 'bytes[]', value: ['0x', '0x01', `0x${'ab'.repeat(70)}`] },
      { name: 'n', type: 'uint256', value: '7' },
    ]
    const def = 'bytes32 id,string[] tags,bytes[] blobs,uint256 n'
    expect(decodeEasData(def, encodeEasData(def, fields)).map((f) => f.value)).toEqual([
      `0x${Buffer.from('local-id').toString('hex').padEnd(64, '0')}`,
      ['a', '', 'é'.repeat(40)],
      ['0x', '0x01', `0x${'ab'.repeat(70)}`],
      7n,
    ])
  })
})

it('NO_EXPIRATION is 0n', () => {
  expect(NO_EXPIRATION).toBe(0n)
})
