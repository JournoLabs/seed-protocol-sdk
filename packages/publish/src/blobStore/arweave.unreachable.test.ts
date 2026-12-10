import { describe, expect, test } from 'bun:test'
import { initPublish } from '../config'
import { PublishServiceUnreachableError } from '../errors'
import { arweaveBlobStore } from './arweave'

function deadUrl(path = ''): string {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') })
  const url = `http://127.0.0.1:${server.port}${path}`
  server.stop(true)
  return url
}

describe('an upload when the upload API gives no response', () => {
  test('throws UPLOAD_SERVICE_UNREACHABLE with the batch URL', async () => {
    const base = deadUrl()
    initPublish({ uploadApiBaseUrl: base })
    const err = await arweaveBlobStore.send([{ raw: new Uint8Array([1, 2, 3]) }], {}).then(
      () => {
        throw new Error('expected the upload to fail')
      },
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(PublishServiceUnreachableError)
    expect(err).toMatchObject({ code: 'UPLOAD_SERVICE_UNREACHABLE', url: `${base}/api/upload/arweave/batch`, userOpSent: undefined })
    expect((err as Error).cause).toBeDefined()
  })

  test('an answer with an error status stays a plain error', async () => {
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('bad gateway', { status: 502 }) })
    try {
      initPublish({ uploadApiBaseUrl: `http://127.0.0.1:${server.port}` })
      const err = await arweaveBlobStore.send([{ raw: new Uint8Array([1]) }], {}).catch((e: unknown) => e)
      expect(err).not.toBeInstanceOf(PublishServiceUnreachableError)
      expect((err as Error).message).toContain('502')
    } finally {
      server.stop(true)
    }
  })
})
