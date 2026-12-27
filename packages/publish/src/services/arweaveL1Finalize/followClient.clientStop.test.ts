// @vitest-environment node
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { arweaveL1FinalizeJobs, BaseDb, client } from '@seedprotocol/sdk'
import { initPublish } from '~/config'

/** The L1 follow-up runs while the client does: `client.stop()` ends it, `client.init` starts it again. */

let project: string
let originalCwd: string
let gateway: Server
let requests: string[]
/** Requests left unanswered while `hold` is set. */
let held: ServerResponse[]
let hold: boolean

const start = () => client.init({ config: { filesDir: path.join(project, '.seed') }, addresses: [] } as never)
const jobs = () => BaseDb.getAppDb()!.select().from(arweaveL1FinalizeJobs)

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  requests = []
  held = []
  hold = false
  gateway = createServer((req, res) => {
    requests.push(req.url ?? '')
    if (hold) {
      held.push(res)
      return
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(req.url === '/graphql' ? { data: { transaction: null } } : { network: 'arweave.localnet' }))
  })
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`

  originalCwd = process.cwd()
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'seed-l1-follow-up-')))
  process.chdir(project)
  await start()
  await BaseDb.getAppDb()!.insert(arweaveL1FinalizeJobs).values({
    seedLocalId: 'seed-1',
    dataItemId: 'item-1',
    phase: 'pending_l1',
    statusJson: 'from an earlier check',
    createdAt: 1,
    updatedAt: 1,
  } as never)
  initPublish({ uploadApiBaseUrl: origin, arweaveGraphqlUrl: `${origin}/graphql` } as never)
}, 60_000)

afterEach(async () => {
  for (const res of held) res.destroy()
  if (client.isInitialized()) await client.stop()
  vi.useRealTimers()
  gateway.closeAllConnections()
  await new Promise((resolve) => gateway.close(resolve))
  process.chdir(originalCwd)
  fs.rmSync(project, { recursive: true, force: true })
})

/** Restarts the client, so the follow-up starts with the job in the database. */
const restart = async () => {
  await client.stop()
  requests = []
  await start()
}
const asked = (url: string) => vi.waitFor(() => expect(requests).toContain(url), { timeout: 10_000 })

describe('the Arweave L1 follow-up and the client', () => {
  it('starts again with the next init', async () => {
    await restart()
    await asked('/graphql')
    await restart()
    await asked('/graphql')
  }, 60_000)

  it('leaves no timer running after client.stop()', async () => {
    await restart()
    await asked('/graphql')
    await client.stop()
    expect(vi.getTimerCount()).toBe(0)
  }, 60_000)

  it('does not start when the client stops before it could', async () => {
    await restart()
    // The leader wait and the worker's import are still under way.
    await client.stop()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(vi.getTimerCount()).toBe(0)
    expect(requests).not.toContain('/graphql')
  }, 60_000)

  it('gives up a request in flight, and leaves its job as it was', async () => {
    await client.stop()
    hold = true
    await start()
    await vi.waitFor(() => expect(held).toHaveLength(1), { timeout: 10_000 })

    await client.stop()

    await start()
    expect(await jobs()).toMatchObject([{ phase: 'pending_l1', statusJson: 'from an earlier check', updatedAt: 1 }])
  }, 60_000)
})
