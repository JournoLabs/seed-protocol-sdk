/** Thrown by {@link readBody} for a body that stopped arriving. */
export class BodyStalledError extends Error {
  constructor(timeoutMs: number) {
    super(`The response body stalled: it was not read within ${timeoutMs} ms`)
    this.name = 'BodyStalledError'
  }
}

/** Thrown by {@link readBody} for a body over `maxBytes`. */
export class BodyTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`The response body is over ${maxBytes} bytes`)
    this.name = 'BodyTooLargeError'
  }
}

/**
 * The response's body. Without `maxBytes`, `timeoutMs` is how long to wait for each next part, so a
 * large body that keeps arriving is read to the end. With it, `timeoutMs` covers the whole body, and
 * reading stops at the limit. The request is cancelled in both cases.
 */
export async function readBody(
  response: Response,
  { timeoutMs, maxBytes }: { timeoutMs: number; maxBytes?: number },
): Promise<Uint8Array> {
  const reader = response.body?.getReader()
  // No stream to read from: an empty body, or a fetch without response streams.
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (maxBytes !== undefined && bytes.byteLength > maxBytes) throw new BodyTooLargeError(maxBytes)
    return bytes
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  let onTimeout = () => {}
  const stalled = new Promise<never>((_resolve, reject) => {
    onTimeout = () => reject(new BodyStalledError(timeoutMs))
  })
  const startTimer = () => {
    clearTimeout(timer)
    timer = setTimeout(onTimeout, timeoutMs)
  }

  const chunks: Uint8Array[] = []
  let length = 0
  try {
    if (maxBytes !== undefined && Number(response.headers.get('content-length')) > maxBytes) {
      throw new BodyTooLargeError(maxBytes)
    }
    startTimer()
    for (;;) {
      const next = await Promise.race([reader.read(), stalled])
      if (next.done) break
      chunks.push(next.value)
      length += next.value.byteLength
      if (maxBytes === undefined) startTimer()
      else if (length > maxBytes) throw new BodyTooLargeError(maxBytes)
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    clearTimeout(timer)
  }

  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}
