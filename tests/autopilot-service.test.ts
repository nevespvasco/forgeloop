import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AutopilotStore } from '../src/core/autopilot/store'
import { createAutopilotService, type AutopilotDeps } from '../src/core/autopilot/service'
import { VERIFICATION_ERROR_PREFIX, AUTOPILOT_TASK_INPUT, autopilotSettingsIssues } from '../src/shared/autopilot-helpers'
import type { CiWatchView } from '../src/shared/ci'
import type { Factory, GithubSettings, Project, Run, RunEvent, WorkItem } from '../src/shared/domain'
import { intake, projectWith, readyFactory } from './autopilot-fixtures'

const page = (n: number) => ({ source: 'notion' as const, pageId: `${String(n).padStart(8, '0')}111122223333444444444444` })
const item = (n: number, updatedAt = n): WorkItem => ({ ref: page(n), title: `Task ${n}`, url: 'https://www.notion.so/x', state: 'Ready', reasons: ['board'], labels: [], container: 'Board', updatedAt })
const PR = { repo: 'acme/app', number: 7 }
const noObsidian = { vaults: async () => ({ enabled: false, ids: [] as string[] }), describe: async () => ({ vaultName: '', folders: [], fields: [], truncated: false }), listAssigned: async () => [] as WorkItem[] }
const note = (path: string, updatedAt = 1): WorkItem => ({ ref: { source: 'obsidian', vaultId: 'notes', path }, title: path, url: '', state: 'ready', reasons: ['board'], labels: [], container: 'Notes', updatedAt })

describe('project autopilot service (ADR-0085)', () => {
  let dir: string
  let projects: Map<string, Project>
  let factories: Map<string, Factory>
  let started: { options: { factoryId: string; input: string; origin?: unknown; requestId?: string }; trigger: string; inherit?: unknown }[]
  let runs: Map<string, Run>
  let tasks: WorkItem[]
  let notes: WorkItem[]
  let vaultList: { enabled: boolean; ids: string[] }
  let watches: CiWatchView[]
  let paused: boolean
  let notified: string[]
  let finishFix: ReturnType<typeof vi.fn<(run: Run) => Promise<string>>>
  let store: AutopilotStore
  let clock: number
  let github: GithubSettings

  const make = (over: Partial<AutopilotDeps> = {}) =>
    createAutopilotService({
      store,
      projects: {
        get: async (id) => projects.get(id) ?? null,
        list: async () => [...projects.values()],
        save: async (p) => (projects.set(p.id, p), p)
      },
      getFactory: async (id) => factories.get(id) ?? null,
      githubSettings: async () => github,
      source: { listUsers: async () => [], describeBoard: async () => ({ title: 'B', people: [], statuses: [] }), listAssigned: async () => tasks,
        obsidian: { vaults: async () => vaultList, describe: async () => ({ vaultName: 'Notes', folders: [], fields: [], truncated: false }), listAssigned: async () => notes }
      },
      startRun: async (options, trigger, inherit) => {
        started.push({ options, trigger, ...(inherit ? { inherit } : {}) })
        const runId = `run${started.length}`
        runs.set(runId, { id: runId, status: 'running', ...(inherit ? { workspace: inherit.workspace } : { workspace: { mode: 'worktree', sourcePath: '/tmp/proj', path: '/tmp/wt', branch: 'autopilot/x' } }) } as unknown as Run)
        return { runId }
      },
      getRun: async (id) => runs.get(id) ?? null,
      ciWatches: async () => watches,
      finishFix,
      notify: async (text) => (notified.push(text), true),
      paused: () => paused,
      now: () => clock,
      ...over
    })

  const enabled = (extra: Partial<NonNullable<Project['autopilot']>> = {}): Project =>
    projectWith({ autopilot: { enabled: true, source: 'notion', notion: intake, factoryId: 'work', intervalMinutes: 30, ...extra } })

  const finished = (runId: string, status: 'succeeded' | 'failed' | 'cancelled', error?: string): RunEvent =>
    ({ seq: 1, ts: 1, runId, type: 'run.finished', status, ...(error ? { error } : {}), usage: { inputTokens: 0, outputTokens: 0 } }) as unknown as RunEvent
  const opened = (runId: string): RunEvent => ({ seq: 1, ts: 1, runId, type: 'pr.opened', repo: PR.repo, number: PR.number, url: 'https://github.com/acme/app/pull/7', head: 'h', base: 'main', draft: false, existing: false, path: 'pr' }) as RunEvent
  const view = (over: { state?: 'open' | 'closed' | 'merged'; ci?: 'success' | 'failure' | 'pending' | 'none'; fixed?: number; max?: number }): CiWatchView =>
    ({
      watch: { ref: PR, autoFix: true, maxAttempts: over.max ?? 2, fixedShas: Array.from({ length: over.fixed ?? 0 }, (_, i) => String(i).repeat(40).slice(0, 40)), addedAt: 1 },
      status: { ref: PR, state: over.state ?? 'open', ci: over.ci ?? 'pending', checks: [] }
    }) as unknown as CiWatchView

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'autopilot-svc-'))
    clock = 1_000_000
    store = new AutopilotStore(join(dir, 'autopilot.json'), () => ++clock)
    projects = new Map([['proj', enabled()]])
    factories = new Map([['work', readyFactory('work', 'proj', 'work')], ['fix', readyFactory('fix', 'proj', 'fix')]])
    started = []
    runs = new Map()
    tasks = [item(1)]
    notes = []
    vaultList = { enabled: true, ids: ['notes'] }
    watches = []
    paused = false
    notified = []
    finishFix = vi.fn(async (_run: Run) => 'Pushed a fix of 1 file to autopilot/x.')
    github = { enabled: true, apiUrl: 'https://api.github.com', auth: 'token', owners: [], ci: { watch: true, autoFix: true } } as GithubSettings
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  describe('switching it on', () => {
    beforeEach(() => projects.set('proj', projectWith()))

    it('works once the filter and both factories are ready', async () => {
      const status = await make().configure('proj', { enabled: true, notion: intake, factoryId: 'work' })
      expect(status.config.enabled).toBe(true)
      expect(status.issues).toEqual([])
      expect(projects.get('proj')?.autopilot?.enabled).toBe(true)
    })

    it('refuses with every reason when something is missing, and saves nothing', async () => {
      factories.set('work', readyFactory('work', 'proj', 'work', { unattendedCommandAccess: false, workspace: { mode: 'folder' } }))
      await expect(make().configure('proj', { enabled: true, factoryId: 'work' })).rejects.toThrow(/cannot be switched on[\s\S]*Choose whose tasks[\s\S]*own worktree[\s\S]*command access/)
      expect(projects.get('proj')?.autopilot).toBeUndefined()
    })

    it('refuses a factory that would wait for a person or has no pull request', async () => {
      factories.set('work', readyFactory('work', 'proj', 'work', { steps: [{ id: 'ask', title: 'Interview', kind: 'plan', prompt: 'p', askQuestions: true, whenNobodyAnswers: 'wait' }] }))
      await expect(make().configure('proj', { enabled: true, notion: intake, factoryId: 'work' })).rejects.toThrow(/no pull-request step[\s\S]*waits for a person to answer/)
    })

    it('refuses a factory from another project and one whose fix factory cannot push by itself', async () => {
      factories.set('work', readyFactory('work', 'other', 'work'))
      await expect(make().configure('proj', { enabled: true, notion: intake, factoryId: 'work' })).rejects.toThrow(/belongs to another project/)
      factories.set('work', readyFactory('work', 'proj', 'work'))
      const weak = readyFactory('fix', 'proj', 'fix')
      weak.autonomy!.gates.push = 'ask'
      factories.set('fix', weak)
      await expect(make().configure('proj', { enabled: true, notion: intake, factoryId: 'work' })).rejects.toThrow(/pushing a fix must be allowed/)
    })

    it('refuses while the app does not follow or fix pull request checks, saying where to switch them on', async () => {
      github = { ...github, ci: { ...github.ci!, autoFix: false } }
      await expect(make().configure('proj', { enabled: true, notion: intake, factoryId: 'work' })).rejects.toThrow(/Fixing failing checks is off[\s\S]*"Allow fixing failing checks" in Settings → Integrations → GitHub/)
      github = { ...github, ci: { ...github.ci!, watch: false } }
      await expect(make().configure('proj', { enabled: true, notion: intake, factoryId: 'work' })).rejects.toThrow(/Following pull request checks is off[\s\S]*"Follow pull request checks"/)
      github = { ...github, enabled: false }
      await expect(make().configure('proj', { enabled: true, notion: intake, factoryId: 'work' })).rejects.toThrow(/GitHub is switched off/)
      expect(projects.get('proj')?.autopilot).toBeUndefined()
      // Switching off still works, and the status says what is missing.
      const status = await make().configure('proj', { enabled: false, notion: intake, factoryId: 'work' })
      expect(status.issues).toEqual([expect.stringMatching(/GitHub is switched off/)])
    })

    it('always lets it be switched off, and rejects malformed settings', async () => {
      projects.set('proj', enabled())
      factories.clear()
      const status = await make().configure('proj', { enabled: false, notion: intake, factoryId: 'work' })
      expect(status.config.enabled).toBe(false)
      await expect(make().configure('proj', { intervalMinutes: 1 })).rejects.toThrow(/not valid/)
    })
  })

  describe('taking a task', () => {
    it('starts one unattended run for the oldest task, from the reviewed factory, with the page as its origin', async () => {
      tasks = [item(2, 50), item(1, 10)]
      const status = await make().checkNow('proj')
      expect(started).toHaveLength(1)
      expect(started[0]).toMatchObject({ trigger: 'autopilot', options: { factoryId: 'work', input: AUTOPILOT_TASK_INPUT, origin: page(1) } })
      expect(started[0]?.options.requestId).toMatch(/^autopilot:proj:00000001/)
      expect(status.records).toHaveLength(1)
      expect(status.records[0]).toMatchObject({ state: 'running', runId: 'run1', title: 'Task 1' })
    })

    it('never starts a second task while one is in progress, nor the same task again', async () => {
      tasks = [item(1, 10), item(2, 20)]
      const svc = make()
      await svc.checkNow('proj')
      await svc.checkNow('proj')
      expect(started).toHaveLength(1)
      svc.onRunEvent(finished('run1', 'failed', 'boom'))
      await svc.settled()
      await svc.checkNow('proj')
      expect(started).toHaveLength(2)
      expect(started[1]?.options.origin).toEqual(page(2))
    })

    it('starts nothing while autonomy is paused, or when the project is off or the factory no longer qualifies', async () => {
      paused = true
      let status = await make().checkNow('proj')
      expect(started).toHaveLength(0)
      expect(status.lastError).toMatch(/paused/)
      paused = false
      factories.set('work', readyFactory('work', 'proj', 'work', { unattendedCommandAccess: false }))
      status = await make().checkNow('proj')
      expect(started).toHaveLength(0)
      expect(status.lastError).toMatch(/cannot run/)
      projects.set('proj', enabled({ enabled: false }))
      await make().checkNow('proj')
      expect(started).toHaveLength(0)
    })

    it('starts nothing once following checks is switched off for the whole app', async () => {
      github = { ...github, ci: { ...github.ci!, watch: false } }
      const status = await make().checkNow('proj')
      expect(started).toHaveLength(0)
      expect(status.lastError).toMatch(/cannot run: Following pull request checks is off/)
    })

    it('records a start that failed instead of retrying it, and reports a failing source', async () => {
      const svc = make({ startRun: async () => { throw new Error('daily limit reached') } })
      const status = await svc.checkNow('proj')
      expect(status.records[0]).toMatchObject({ state: 'failed', reason: expect.stringContaining('daily limit reached') })
      const broken = make({ source: { listUsers: async () => [], describeBoard: async () => ({ title: '', people: [], statuses: [] }), listAssigned: async () => { throw new Error('Notion is down') }, obsidian: noObsidian } })
      await expect(broken.checkNow('proj')).rejects.toThrow(/Notion is down/)
      expect((await broken.status('proj')).lastError).toMatch(/Notion is down/)
    })
  })

  describe('following the run to green', () => {
    const taken = async () => {
      const svc = make()
      await svc.checkNow('proj')
      return svc
    }

    it('moves to waiting-checks when the pull request opens, and to green when its checks pass (once told in Slack)', async () => {
      const svc = await taken()
      svc.onRunEvent(opened('run1'))
      svc.onRunEvent(finished('run1', 'succeeded'))
      await svc.settled()
      expect((await svc.records())[0]).toMatchObject({ state: 'waiting-checks', pullRequest: PR })
      runs.set('run1', { id: 'run1', status: 'succeeded' } as unknown as Run)
      watches = [view({ ci: 'pending' })]
      await svc.reconcile()
      expect((await svc.records())[0]?.state).toBe('waiting-checks')
      watches = [view({ ci: 'success' })]
      await svc.reconcile()
      await svc.reconcile()
      expect((await svc.records())[0]).toMatchObject({ state: 'green', notified: true })
      expect(notified).toHaveLength(1)
      expect(notified[0]).toContain('acme/app#7')
    })

    it('is not green while the run still works, or a fix is being made', async () => {
      const svc = await taken()
      svc.onRunEvent(opened('run1'))
      await svc.settled()
      watches = [view({ ci: 'success' })]
      await svc.reconcile()
      expect((await svc.records())[0]?.state).toBe('waiting-checks')
    })

    it('says why a run failed, and tells verification apart from other failures', async () => {
      const svc = await taken()
      svc.onRunEvent(finished('run1', 'failed', `${VERIFICATION_ERROR_PREFIX}: security still fails after 3 rounds.`))
      await svc.settled()
      expect((await svc.records())[0]).toMatchObject({ state: 'not-good-enough', reason: expect.stringContaining('security') })
      await svc.retry('proj', page(1))
      await svc.checkNow('proj')
      svc.onRunEvent(finished('run2', 'failed', 'The step failed'))
      await svc.settled()
      expect((await svc.records())[0]).toMatchObject({ state: 'failed', reason: 'The step failed' })
    })

    it('fails a run that finished without opening a pull request, and a pull request closed unmerged', async () => {
      const svc = await taken()
      svc.onRunEvent(finished('run1', 'succeeded'))
      await svc.settled()
      expect((await svc.records())[0]).toMatchObject({ state: 'failed', reason: expect.stringContaining('without opening') })
      await svc.retry('proj', page(1))
      await svc.checkNow('proj')
      svc.onRunEvent(opened('run2'))
      await svc.settled()
      runs.set('run2', { id: 'run2', status: 'succeeded' } as unknown as Run)
      watches = [view({ state: 'closed' })]
      await svc.reconcile()
      expect((await svc.records())[0]).toMatchObject({ state: 'failed', reason: expect.stringContaining('closed') })
    })

    it('gives up when the checks still fail after the allowed fix attempts, but not while a fix is running', async () => {
      const svc = await taken()
      svc.onRunEvent(opened('run1'))
      await svc.settled()
      runs.set('run1', { id: 'run1', status: 'succeeded' } as unknown as Run)
      watches = [view({ ci: 'failure', fixed: 1, max: 2 })]
      await svc.reconcile()
      expect((await svc.records())[0]?.state).toBe('waiting-checks')
      watches = [view({ ci: 'failure', fixed: 2, max: 2 })]
      await svc.reconcile()
      expect((await svc.records())[0]).toMatchObject({ state: 'gave-up', reason: expect.stringContaining('2 automatic fix attempts') })
    })
  })

  describe('fixing failing checks in the same worktree', () => {
    it('runs the fix as an autopilot run in the work run’s worktree, then finishes it on success', async () => {
      const svc = make()
      await svc.checkNow('proj')
      svc.onRunEvent(opened('run1'))
      await svc.settled()
      const owner = await svc.ownerOfPr(PR)
      expect(owner?.runId).toBe('run1')
      const { runId } = await svc.startFix(owner!, { factoryId: 'fix', input: 'report', origin: { source: 'github', repo: PR.repo, number: PR.number, kind: 'pr' } })
      expect(started.at(-1)).toMatchObject({ trigger: 'autopilot', inherit: { workspace: { path: '/tmp/wt', branch: 'autopilot/x' } } })
      expect((await svc.records())[0]?.fixRunId).toBe(runId)

      runs.set(runId, { id: runId, status: 'succeeded' } as unknown as Run)
      svc.onRunEvent(finished(runId, 'succeeded'))
      await svc.settled()
      expect(finishFix).toHaveBeenCalledTimes(1)
      expect((await svc.records())[0]?.reason).toBe('Pushed a fix of 1 file to autopilot/x.')
    })

    it('records why a fix was not pushed, and never touches a failed fix run', async () => {
      finishFix.mockRejectedValueOnce(new Error('The autonomy policy does not let this fix be pushed without asking.'))
      const svc = make()
      await svc.checkNow('proj')
      svc.onRunEvent(opened('run1'))
      await svc.settled()
      const { runId } = await svc.startFix((await svc.ownerOfPr(PR))!, { factoryId: 'fix', input: 'r' })
      runs.set(runId, { id: runId, status: 'succeeded' } as unknown as Run)
      svc.onRunEvent(finished(runId, 'succeeded'))
      await svc.settled()
      expect((await svc.records())[0]?.reason).toMatch(/not pushed: The autonomy policy/)
      svc.onRunEvent(finished(runId, 'failed', 'x'))
      await svc.settled()
      expect(finishFix).toHaveBeenCalledTimes(1)
      expect((await svc.records())[0]?.reason).toMatch(/fix run failed/)
    })

    it('owns only a pull request that autopilot opened and still follows', async () => {
      const svc = make()
      expect(await svc.ownerOfPr(PR)).toBeUndefined()
      await svc.checkNow('proj')
      svc.onRunEvent(opened('run1'))
      await svc.settled()
      expect(await svc.ownerOfPr({ repo: 'ACME/app', number: 7 })).toBeDefined()
      expect(await svc.ownerOfPr({ repo: 'acme/app', number: 8 })).toBeUndefined()
    })
  })

  describe('the timer', () => {
    it('looks again only after the interval, and not while paused', async () => {
      const calls = vi.fn(async () => [] as WorkItem[])
      const svc = make({ tickMs: 5, source: { listUsers: async () => [], describeBoard: async () => ({ title: '', people: [], statuses: [] }), listAssigned: calls, obsidian: noObsidian } })
      svc.start()
      await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(1))
      await new Promise((r) => setTimeout(r, 40))
      expect(calls).toHaveBeenCalledTimes(1)
      clock += 31 * 60_000
      await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(2))
      paused = true
      clock += 31 * 60_000
      await new Promise((r) => setTimeout(r, 40))
      expect(calls).toHaveBeenCalledTimes(2)
      svc.stop()
    })
  })
})

describe('the GitHub settings autopilot needs (ADR-0085)', () => {
  const base = { enabled: true, apiUrl: 'https://api.github.com', auth: 'token', owners: [] } as const

  it('wants GitHub, following checks and fixing them, each with one reason', () => {
    expect(autopilotSettingsIssues(undefined)).toEqual([expect.stringMatching(/GitHub is switched off/)])
    expect(autopilotSettingsIssues({ ...base, enabled: false, ci: { watch: true, autoFix: true } })).toEqual([expect.stringMatching(/GitHub is switched off/)])
    expect(autopilotSettingsIssues(base)).toEqual([expect.stringMatching(/Following pull request checks is off/)])
    expect(autopilotSettingsIssues({ ...base, ci: { watch: false, autoFix: true } })).toEqual([expect.stringMatching(/Following pull request checks is off/)])
    expect(autopilotSettingsIssues({ ...base, ci: { watch: true, autoFix: false } })).toEqual([expect.stringMatching(/Fixing failing checks is off/)])
    expect(autopilotSettingsIssues({ ...base, ci: { watch: true, autoFix: true } })).toEqual([])
  })
})
