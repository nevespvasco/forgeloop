import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createAutopilotServices } from '@core/editions/autopilot/services'
import type { EditionHost } from '@core/editions/autopilot/services'
import type { AutopilotApi } from '@autopilot/shared/api'
import { AUTOPILOT_BRIDGE_METHODS } from '@autopilot/shared/bridge-methods'
import { defaultProjectConfig } from '@autopilot/shared/types'

vi.stubGlobal('window', { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis) })
vi.stubGlobal('__MOCK_API__', true)
const { createMockApi } = await import('../src/editions/autopilot/renderer/src/mock')

const cleanup: string[] = []
afterAll(async () => {
  for (const d of cleanup) await rm(d, { recursive: true, force: true })
})

async function realServices() {
  const dataDir = await mkdtemp(join(tmpdir(), 'edition-api-'))
  cleanup.push(dataDir)
  const host: EditionHost = {
    dataDir,
    cipher: { backend: async () => 'os-keychain', encrypt: async (s) => Buffer.from(`enc:${s}`), decrypt: async (b) => b.toString().replace(/^enc:/, '') },
    appVersion: '0.0.0-test',
    platform: 'linux',
    chooseSavePath: async () => null,
    chooseOpenFile: async () => null,
    chooseDirectory: async () => null,
    revealInFileManager: async () => undefined,
    writeTextFile: async () => undefined,
    readTextFile: async () => '',
    publish: () => undefined
  }
  const services = createAutopilotServices(host)
  await services.init()
  return services
}

describe('the bridge table of the Autopilot edition', () => {
  it('lists only methods the services really have, so main never dispatches into nothing', async () => {
    const services = (await realServices()) as unknown as Record<string, Record<string, unknown>>
    for (const [ns, methods] of Object.entries(AUTOPILOT_BRIDGE_METHODS)) {
      for (const m of methods) expect(typeof services[ns]?.[m], `${ns}.${m}`).toBe('function')
    }
  })
})

type Subject = Pick<AutopilotApi, 'autonomy' | 'setup' | 'work' | 'app' | 'failures' | 'taskApp'>
const adapters: Record<string, () => Promise<Subject>> = {
  core: async () => (await realServices()) as unknown as Subject,
  mock: async () => createMockApi()
}

/** The mock (`npm run dev:ui:autopilot`) and the services are two adapters of one `AutopilotApi`: they give the same answers to the same questions (ADR-0015). */
describe.each(Object.entries(adapters))('AutopilotApi contract: %s', (_name, make) => {
  it('names the other app and says whether it is installed (ADR-0111)', async () => {
    const other = await (await make()).app.sibling()
    expect(other).toEqual({ name: expect.stringContaining('Forgeloop'), installed: expect.any(Boolean) })
  })

  it('reads the failure ledger through the bridge (ADR-0124); a fresh install has no repeated failure', async () => {
    const api = await make()
    const patterns = await api.failures.patterns()
    expect(Array.isArray(patterns)).toBe(true)
    if (_name === 'core') expect(patterns).toEqual([])
  })

  it('pauses and resumes autonomy', async () => {
    const api = await make()
    await api.autonomy.setPaused(true)
    expect(await api.autonomy.paused()).toBe(true)
    await api.autonomy.setPaused(false)
    expect(await api.autonomy.paused()).toBe(false)
  })

  it('refuses to switch a project on before its setup is done', async () => {
    const api = await make()
    let id: string
    if (_name === 'core') {
      const dir = await mkdtemp(join(tmpdir(), 'edition-proj-'))
      cleanup.push(dir)
      execFileSync('git', ['init', '-q'], { cwd: dir })
      id = (await api.setup.addProject(dir)).id
    } else {
      id = (await api.setup.addProject('/home/dev/another')).id
    }
    await expect(api.setup.save(id, { ...defaultProjectConfig(), enabled: true })).rejects.toThrow()
    const card = (await api.work.board()).projects.find((p) => p.id === id)
    expect(card?.enabled).toBe(false)
  })

  it('gives a usage history of thirty local days, today last, with every series as long as the days', async () => {
    const api = await make()
    const h = await api.work.usage()
    expect(h.days).toHaveLength(30)
    expect(h.days.at(-1)).toBe(new Date(new Date().setHours(0, 0, 0, 0)).getTime())
    expect(h.days).toEqual([...h.days].sort((a, b) => a - b))
    for (const s of [h.all, h.tasks, h.fixes, ...h.projects, ...h.topTasks]) for (const values of [s.costUsd, s.tokens, s.runs]) expect(values).toHaveLength(30)
    const total = (values: number[]): number => values.reduce((a, b) => a + b, 0)
    expect(total(h.all.runs)).toBe(total(h.tasks.runs) + total(h.fixes.runs))
    expect(h.topTasks.length).toBeLessThanOrEqual(8)
  })

  it('shows a new project with the safe defaults: off, integration branch set, production branches listed', async () => {
    const api = await make()
    const dir = _name === 'core' ? await mkdtemp(join(tmpdir(), 'edition-proj-')) : '/home/dev/third'
    if (_name === 'core') {
      cleanup.push(dir)
      execFileSync('git', ['init', '-q'], { cwd: dir })
      await writeFile(join(dir, 'a.txt'), 'x')
    }
    const { id } = await api.setup.addProject(dir)
    const config = await api.setup.get(id)
    expect(config.enabled).toBe(false)
    expect(config.integrationBranch).toBeTruthy()
    expect(config.prodBranches).toContain('main')
    expect(config.prodBranches).not.toContain(config.integrationBranch)
    expect(config.maxActiveTasks).toBe(1)
    // Merging with no approval (ADR-0112) is off until a person asks for it.
    expect(config.mergeWithoutApproval).toBe(false)
  })

  it('keeps the choice to merge without an approval across a save, and across a fresh read', async () => {
    const api = await make()
    const dir = _name === 'core' ? await mkdtemp(join(tmpdir(), 'edition-proj-')) : '/home/dev/solo'
    if (_name === 'core') {
      cleanup.push(dir)
      execFileSync('git', ['init', '-q'], { cwd: dir })
      await writeFile(join(dir, 'a.txt'), 'x')
    }
    const { id } = await api.setup.addProject(dir)
    const config = await api.setup.get(id)
    await api.setup.save(id, { ...config, mergeWithoutApproval: true })
    expect((await api.setup.get(id)).mergeWithoutApproval).toBe(true)
    await api.setup.save(id, { ...(await api.setup.get(id)), mergeWithoutApproval: false })
    expect((await api.setup.get(id)).mergeWithoutApproval).toBe(false)
  })

  it("keeps the command that runs a task's app, refuses an address off this computer, and stores a blank one as not set (ADR-0134)", async () => {
    const api = await make()
    const dir = _name === 'core' ? await mkdtemp(join(tmpdir(), 'edition-proj-')) : '/home/dev/app'
    if (_name === 'core') {
      cleanup.push(dir)
      execFileSync('git', ['init', '-q'], { cwd: dir })
      await writeFile(join(dir, 'a.txt'), 'x')
    }
    const { id } = await api.setup.addProject(dir)
    const config = await api.setup.get(id)
    expect(config.app).toBeUndefined()
    // A project without the command cannot run a task's app, and says where to set it.
    expect(await api.taskApp.status(id, 'ANY-1')).toMatchObject({ state: 'unavailable', detail: expect.stringContaining('Environment') })
    await expect(api.setup.save(id, { ...config, app: { command: 'npm run dev', url: 'http://example.com:5173' } })).rejects.toThrow(/this computer/)
    await api.setup.save(id, { ...config, app: { command: ' npm run dev ', url: 'http://localhost:5173' } })
    expect((await api.setup.get(id)).app).toEqual({ command: 'npm run dev', url: 'http://localhost:5173' })
    // A task that is not on the board has nothing to run.
    expect((await api.taskApp.status(id, 'ANY-1')).state).toBe('unavailable')
    await expect(api.taskApp.start(id, 'ANY-1')).rejects.toThrow()
    await api.setup.save(id, { ...(await api.setup.get(id)), app: { command: '  ', url: 'http://localhost:5173' } })
    expect((await api.setup.get(id)).app).toBeUndefined()
  })
})
