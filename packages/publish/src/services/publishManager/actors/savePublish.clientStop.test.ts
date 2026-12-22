// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BaseDb, client, publishProcesses } from '@seedprotocol/sdk'
import { markInProgressPublishInterrupted, writePublishSnapshot } from './savePublish'

/** `client.stop()` closes the database only once the `publish_processes` writes asked for are in. */

let project: string
let originalCwd: string

const start = () => client.init({ config: { filesDir: path.join(project, '.seed') }, addresses: [] } as never)

beforeEach(async () => {
  originalCwd = process.cwd()
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'seed-save-publish-stop-')))
  process.chdir(project)
  await start()
}, 60_000)

afterEach(async () => {
  if (client.isInitialized()) await client.stop()
  process.chdir(originalCwd)
  fs.rmSync(project, { recursive: true, force: true })
})

const snapshot = (value: string, status = 'active') => ({
  status,
  value,
  context: { publishRunId: 'run-1', modelName: 'Post' },
})

const rowsAfterRestart = async () => {
  await client.stop()
  await start()
  const rows = await BaseDb.getAppDb()!.select().from(publishProcesses)
  return rows.map((row: { seedLocalId: string; status: string; persistedSnapshot: string }) => ({
    seedLocalId: row.seedLocalId,
    status: row.status,
    value: (JSON.parse(row.persistedSnapshot) as { value: string }).value,
  }))
}

describe('publish_processes writes pending when the client stops', () => {
  it('keeps the last snapshot saved, for every seed', async () => {
    await writePublishSnapshot('seed-1', snapshot('checking'))
    void writePublishSnapshot('seed-1', snapshot('creatingAttestations'))
    void writePublishSnapshot('seed-1', snapshot('success', 'done'))
    void writePublishSnapshot('seed-2', snapshot('checking'))

    const rows = await rowsAfterRestart()

    expect(rows).toHaveLength(2)
    expect(rows).toContainEqual({ seedLocalId: 'seed-1', status: 'completed', value: 'success' })
    expect(rows).toContainEqual({ seedLocalId: 'seed-2', status: 'in_progress', value: 'checking' })
  }, 60_000)

  it('keeps writes queued as earlier ones finish', async () => {
    void (async () => {
      for (let i = 0; i < 30; i++) await writePublishSnapshot('seed-1', snapshot('checking'))
      await markInProgressPublishInterrupted('seed-1')
    })()

    expect(await rowsAfterRestart()).toEqual([{ seedLocalId: 'seed-1', status: 'interrupted', value: 'checking' }])
  }, 60_000)
})
