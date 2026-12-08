import { mkdir, readdir, symlink, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { StepSchema } from '../src/shared/domain'
import { resetDataDir } from '../src/core/store/fs-util'
import { harness } from './service-harness'
import { tempDir } from './helpers'

/** Starting over (ADR-0062): the data folder is emptied, the app restarts, and nothing outside the folder is touched. */

describe('resetDataDir', () => {
  it('empties the folder but keeps it, and never follows a link out of it', async () => {
    const outside = await tempDir()
    await writeFile(join(outside, 'keep.txt'), 'mine')
    const dir = await tempDir()
    await mkdir(join(dir, 'runs', 'r1'), { recursive: true })
    await writeFile(join(dir, 'runs', 'r1', 'run.json'), '{}')
    await writeFile(join(dir, 'secrets.json'), '{}')
    await symlink(outside, join(dir, 'link'))
    await resetDataDir(dir)
    expect(await readdir(dir)).toEqual([])
    expect(await readdir(outside)).toEqual(['keep.txt'])
  })

  it('refuses a folder that could be a disk or a home folder', async () => {
    await expect(resetDataDir('/')).rejects.toThrow(/Refusing/)
    await expect(resetDataDir('relative/path')).rejects.toThrow(/Refusing/)
  })
})

const servers: Server[] = []
afterEach(() => servers.splice(0).forEach((s) => s.closeAllConnections()))

describe('app.resetAll', () => {
  it('erases what the app stored, restarts, and leaves the project folder alone', async () => {
    const h = await harness()
    let restarts = 0
    h.host.restart = () => void restarts++
    const folder = await tempDir()
    await writeFile(join(folder, 'index.ts'), 'export {}')
    const project = await h.api.projects.createFromFolder(folder)
    await h.api.factories.createFromTemplate('pr-description', undefined, project.id)
    await h.api.integrations.setSecret('github', 'ghp_faketoken1234567890')
    expect(await readdir(h.dataDir)).not.toEqual([])

    await h.api.app.resetAll()

    expect(restarts).toBe(1)
    expect(await readdir(h.dataDir)).toEqual([])
    expect(await readdir(folder)).toEqual(['index.ts'])
    // A fresh start: nothing is left in what the app reads back.
    expect(await h.api.factories.list()).toEqual([])
    expect(await h.api.projects.list()).toEqual([])
  })

  it('refuses while a run is active and erases nothing', async () => {
    const h = await harness()
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const server = createServer((req, res) => {
      req.on('data', () => undefined)
      req.on('end', () => {
        void gate.then(() => {
          res.writeHead(200)
          res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`)
        })
      })
    })
    servers.push(server)
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    await h.api.providers.save({
      ...(await h.api.providers.list()).find((p) => p.id === 'ollama')!,
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      enabled: true,
      defaultModel: 'local'
    })
    const project = await h.api.projects.createFromFolder('/work/shop')
    const base = await h.api.factories.createFromTemplate('pr-description', undefined, project.id)
    const factory = await h.api.factories.save({ ...base, providerId: 'ollama', steps: [StepSchema.parse({ id: 'a', title: 'a', kind: 'custom', prompt: 'a' })] })
    const { runId } = await h.api.runs.start({ factoryId: factory.id, input: 'task' })

    await expect(h.api.app.resetAll()).rejects.toThrow(/still active/)
    expect(await h.api.factories.list()).toHaveLength(1)

    release()
    await h.finished(runId)
    await h.api.app.resetAll()
    expect(await h.api.factories.list()).toEqual([])
  })
})
