import { mkdir, readdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { StepSchema } from '../src/shared/domain'
import { resetDataDir } from '../src/core/store/fs-util'
import { harness, startServer } from './service-harness'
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
    // A model that does not answer until released, so the run stays active.
    const model = await startServer((_req, res) => {
      void gate.then(() => {
        res.writeHead(200)
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`)
      })
    })
    await h.api.providers.save({ ...(await h.api.providers.list()).find((p) => p.id === 'ollama')!, baseUrl: `${model.url}/v1`, enabled: true, defaultModel: 'local' })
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
