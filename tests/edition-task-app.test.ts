import { createServer, type Server } from 'node:http'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { AppRunManager } from '@core/app-run/manager'
import type { AppRunStatus, Run } from '@shared/domain'
import { createTaskApps, taskAppKey, type TaskAppRuns } from '@core/editions/autopilot/task-app'
import { appIssues, normalizeApp } from '@autopilot/shared/task-app'
import { defaultProjectConfig, type EditionProjectConfig, type TaskRow } from '@autopilot/shared/types'
import type { WebStartInput } from '@core/app-run/types'

/** A stand-in for the app-run manager: it records what it was asked and keeps one server per key, like the real one. */
function fakeAppRuns(fail?: string) {
  const started: WebStartInput[] = []
  const stopped: string[] = []
  const statuses = new Map<string, AppRunStatus>()
  const runs: TaskAppRuns = {
    async startWeb(input) {
      started.push(input)
      const state = fail ? 'failed' : 'ready'
      statuses.set(input.projectId, { projectId: input.projectId, platform: 'web', url: input.config.url, state, startedBy: 'user', startedAt: 1, ...(fail ? { detail: fail } : {}) })
      if (fail) throw new Error(fail)
      return { url: input.config.url, reused: false, startMs: 1, readyMs: 1, keep: input.config.keep, release: async () => undefined }
    },
    async stop(key) {
      stopped.push(key)
      const s = statuses.get(key)
      if (s) statuses.set(key, { ...s, state: 'stopped' })
    },
    status: () => [...statuses.values()],
    runningUrl: (key) => (statuses.get(key)?.state === 'ready' ? statuses.get(key)?.url : undefined),
    output: (key) => (statuses.has(key) ? 'VITE ready\n' : '')
  }
  return { runs, started, stopped }
}

const run = (id: string, path: string): Run => ({ id, workspace: { mode: 'worktree', sourcePath: '/p', path, branch: 'b', base: 'develop' } }) as unknown as Run

function setup(options: { app?: EditionProjectConfig['app']; gone?: string[]; fail?: string } = {}) {
  const appRuns = fakeAppRuns(options.fail)
  const rows: TaskRow[] = [
    { projectId: 'p1', taskId: 'A-1', title: 'a', phase: 'working', runId: 'run-a', updatedAt: 1 },
    { projectId: 'p1', taskId: 'B-2', title: 'b', phase: 'blocked', runId: 'run-b', updatedAt: 1 },
    { projectId: 'p1', taskId: 'C-3', title: 'c', phase: 'queued', updatedAt: 1 }
  ]
  const stored = new Map([['run-a', run('run-a', '/wt/a')], ['run-b', run('run-b', '/wt/b')]])
  const opened: string[] = []
  const apps = createTaskApps({
    appRuns: appRuns.runs,
    task: async (_p, taskId) => rows.find((r) => r.taskId === taskId),
    config: async () => ({ ...defaultProjectConfig(), ...('app' in options ? { app: options.app } : { app: { command: 'npm run dev', url: 'http://localhost:5173' } }) }),
    run: async (id) => stored.get(id),
    isDir: async (path) => !(options.gone ?? []).includes(path),
    openExternal: async (url) => void opened.push(url)
  })
  return { apps, appRuns, opened }
}

describe("a task's app, run from its worktree on a press (ADR-0134)", () => {
  it('starts the saved command in the worktree of the task, under its own key, never taking a server it did not start', async () => {
    const { apps, appRuns } = setup()
    const view = await apps.start('p1', 'A-1')
    expect(view).toMatchObject({ state: 'ready', url: 'http://localhost:5173' })
    const [input] = appRuns.started
    expect(input).toMatchObject({ projectId: taskAppKey('p1'), cwd: '/wt/a', owner: { kind: 'user' } })
    expect(input?.config).toMatchObject({ command: 'npm run dev', url: 'http://localhost:5173', refuseReuse: true, keep: 'until-stopped', open: false })
    // Asked again while it runs, it starts nothing new.
    await apps.start('p1', 'A-1')
    expect(appRuns.started).toHaveLength(1)
  })

  it('says why it cannot run: no command, no worktree yet, or the worktree is gone', async () => {
    expect((await setup({ app: undefined }).apps.status('p1', 'A-1')).state).toBe('unavailable')
    await expect(setup({ app: undefined }).apps.start('p1', 'A-1')).rejects.toThrow(/Environment/)
    expect(await setup().apps.status('p1', 'C-3')).toMatchObject({ state: 'unavailable', detail: expect.stringContaining('no worktree yet') })
    const gone = setup({ gone: ['/wt/a'] })
    expect(await gone.apps.status('p1', 'A-1')).toMatchObject({ state: 'unavailable', detail: expect.stringContaining('gone') })
    await expect(gone.apps.start('p1', 'A-1')).rejects.toThrow(/gone/)
    expect(gone.appRuns.started).toHaveLength(0)
  })

  it('refuses a saved command or address that breaks the rules, even if it reached the store', async () => {
    const { apps, appRuns } = setup({ app: { command: 'npm run dev', url: 'http://10.0.0.5:5173' } })
    await expect(apps.start('p1', 'A-1')).rejects.toThrow(/this computer/)
    expect(appRuns.started).toHaveLength(0)
  })

  it("runs one task's app per project: starting another task's stops the first", async () => {
    const { apps, appRuns } = setup()
    await apps.start('p1', 'A-1')
    expect((await apps.status('p1', 'B-2')).detail).toMatch(/A-1 is running/)
    await apps.start('p1', 'B-2')
    expect(appRuns.stopped).toEqual([taskAppKey('p1')])
    expect(appRuns.started.map((s) => s.cwd)).toEqual(['/wt/a', '/wt/b'])
    expect((await apps.status('p1', 'B-2')).state).toBe('ready')
    expect((await apps.status('p1', 'A-1')).state).toBe('stopped')
  })

  it('opens only the address of the running server of that task, and stops only its own', async () => {
    const { apps, appRuns, opened } = setup()
    await expect(apps.open('p1', 'A-1')).rejects.toThrow(/not running/)
    await apps.start('p1', 'A-1')
    await expect(apps.open('p1', 'B-2')).rejects.toThrow(/not running/)
    await apps.open('p1', 'A-1')
    expect(opened).toEqual(['http://localhost:5173'])
    await apps.stop('p1', 'B-2')
    expect(appRuns.stopped).toEqual([])
    expect((await apps.stop('p1', 'A-1')).state).toBe('stopped')
    expect(appRuns.stopped).toEqual([taskAppKey('p1')])
  })

  it('shows a server that did not come up as failed, with what it printed', async () => {
    const { apps } = setup({ fail: 'Nothing answered at http://localhost:5173 within 120s.' })
    const view = await apps.start('p1', 'A-1')
    expect(view).toMatchObject({ state: 'failed', detail: expect.stringContaining('Nothing answered'), output: expect.stringContaining('VITE') })
  })

  it('gives way before its worktree is removed, and to a run of the project that needs the same address', async () => {
    const { apps, appRuns } = setup()
    await apps.start('p1', 'A-1')
    await apps.beforeRemove('p1', '/wt/b')
    await apps.beforeRun('p1', 'http://localhost:3000')
    await apps.beforeRun('p1', undefined)
    expect(appRuns.stopped).toEqual([])
    await apps.beforeRun('p1', 'http://127.0.0.1:5173/')
    expect(appRuns.stopped).toEqual([taskAppKey('p1')])
    await apps.start('p1', 'A-1')
    await apps.beforeRemove('p1', '/wt/a')
    expect(appRuns.stopped).toEqual([taskAppKey('p1'), taskAppKey('p1')])
  })
})

describe("a task's app on the real app-run manager", () => {
  const cleanup: (() => Promise<unknown>)[] = []
  afterAll(async () => {
    for (const undo of cleanup.reverse()) await undo().catch(() => undefined)
  })
  const freePort = async (): Promise<number> => {
    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const { port } = probe.address() as { port: number }
    await new Promise((resolve) => probe.close(resolve))
    return port
  }

  it('runs a real server from the worktree, and refuses (with an error, not silence) an address something else already answers on', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'task-app-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    await writeFile(join(dir, 'server.js'), "require('http').createServer((q, r) => r.end(process.cwd())).listen(Number(process.argv[2]), '127.0.0.1')\n")
    const port = await freePort()
    const manager = new AppRunManager({ readyIntervalMs: 50 })
    cleanup.push(() => manager.stopAll())
    const rows: TaskRow[] = [{ projectId: 'p1', taskId: 'A-1', title: 'a', phase: 'working', runId: 'run-a', updatedAt: 1 }]
    const apps = createTaskApps({
      appRuns: manager,
      task: async (_p, taskId) => rows.find((r) => r.taskId === taskId),
      config: async () => ({ ...defaultProjectConfig(), app: { command: `node server.js ${port}`, url: `http://127.0.0.1:${port}` } }),
      run: async () => run('run-a', dir),
      isDir: async () => true
    })

    const up = await apps.start('p1', 'A-1')
    expect(up.state).toBe('ready')
    // The server answers with its working folder; on macOS the temp folder is a link (/var → /private/var), so compare real paths.
    expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe(await realpath(dir))
    expect((await apps.stop('p1', 'A-1')).state).toBe('stopped')

    // The person's own server now holds the address: the task's app must say so, not pretend it started.
    const theirs: Server = createServer((_q, r) => r.end('theirs'))
    await new Promise<void>((resolve) => theirs.listen(port, '127.0.0.1', resolve))
    cleanup.push(() => new Promise((resolve) => theirs.close(resolve)))
    await expect(apps.start('p1', 'A-1')).rejects.toThrow()
    expect((await apps.status('p1', 'A-1')).state).not.toBe('ready')
  }, 20_000)
})

describe('the rules of the command that runs the app', () => {
  it('takes a blank command as not set, and asks for a readable command and an address on this computer', () => {
    expect(appIssues(undefined)).toEqual([])
    expect(appIssues({ command: '  ', url: 'https://example.com' })).toEqual([])
    expect(appIssues({ command: 'npm run dev', url: 'http://localhost:5173' })).toEqual([])
    expect(appIssues({ command: 'npm run "dev', url: 'http://localhost:5173' })).toEqual([expect.stringContaining('quotes')])
    expect(appIssues({ command: 'npm run dev', url: 'https://example.com' })).toEqual([expect.stringContaining('this computer')])
  })
  it('stores the command and address trimmed, and a blank command not at all', () => {
    expect(normalizeApp({ ...defaultProjectConfig(), app: { command: ' npm run dev ', url: ' http://localhost:3000 ' } }).app).toEqual({ command: 'npm run dev', url: 'http://localhost:3000' })
    expect('app' in normalizeApp({ ...defaultProjectConfig(), app: { command: '', url: 'http://localhost:3000' } })).toBe(false)
  })
})
