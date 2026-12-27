/**
 * A field of `decodedDataJson` as the OP Sepolia indexer returns it: the value is nested again. It
 * gives a `uint64` as `{ type: 'BigNumber', hex }`.
 */
export const nestedField = (name: string, type: string, value: unknown) => ({
  name,
  type,
  signature: `${type} ${name}`,
  value: { name, type, value },
})
