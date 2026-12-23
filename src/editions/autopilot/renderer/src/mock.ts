import { createPreviewQuality } from '@shared/quality-preview'
import { previewSibling } from '@shared/sibling-helpers'
import type { AutopilotApi, EnvView, ChecklistItem, ProjectCard, TaskAppView, WorkBoard } from '@autopilot/shared/api'
import { appIssues, normalizeApp } from '@autopilot/shared/task-app'
import { defaultProjectConfig, type TaskRow } from '@autopilot/shared/types'
import { followUpCheckLabel, sourceCheckLabel } from '@autopilot/shared/source-label'
import { followUpTool } from '@autopilot/shared/follow-up-target'
import type { IntegrationKind, IntegrationStatus, ProviderConfig, Settings, UpdateStatus } from '@shared/domain'

import { PRESET_PROVIDERS } from '@shared/provider-presets'
import { usageHistory } from '@autopilot/shared/usage'
import { MOCK_ADDRESS_ROUNDS, MOCK_ADDRESS_STOP, mockWorld } from './mock-data'

const INTEGRATIONS: readonly IntegrationKind[] = ['github', 'linear', 'notion', 'typesafe']

/**
 * An in-memory `AutopilotApi` for `npm run dev:ui:autopilot` (ADR-0093): three projects with tasks in every phase and a run for each (see mock-data.ts).
 * It keeps the same rules the app does where a screen depends on them (a project cannot be switched on without its setup).
 */


const siblingSearch = (): string => (typeof window === 'undefined' ? '' : (window.location?.search ?? ''))
/** `?world=empty` is the app on its first start: no project, no provider added, nothing connected. */
const isEmptyWorld = (): boolean => new URLSearchParams(siblingSearch()).get('world') === 'empty'

const PAUSED = 'Autonomy is paused. Switch it back on to continue a task.'

export function createMockApi(): AutopilotApi {
  const now = Date.now()
  const empty = isEmptyWorld()
  const search = new URLSearchParams(siblingSearch())
  /** `?tests=fail`: every connection test is refused. `?keyring=weak`: this computer cannot keep a key well. */
  const options = { testsFail: search.get('tests') === 'fail', weakKeyring: search.get('keyring') === 'weak', noPrices: search.get('prices') === 'none', readsFail: search.get('reads') === 'fail' }
  const world = mockWorld(now)
  if (empty) {
    world.projects.length = world.tasks.length = world.summaries.length = world.allowance.length = 0
    world.today.providers.length = 0
    Object.assign(world.today.all, { costUsd: 0, tokens: 0, runs: 0 })
  }
  const { projects, configs, tasks, runs, summaries, evaluation } = world
  const branches = ['main', 'develop', 'feature/old']
  let paused = false
  // The two providers the mock spend is booked against, then the shipped ones that are not added yet (what the real list returns).
  const providerStore = new Map<string, ProviderConfig>(
    [
      { ...PRESET_PROVIDERS.find((p) => p.id === 'claude-cli')!, id: 'prov-cli', defaultModel: 'sonnet' },
      { ...PRESET_PROVIDERS.find((p) => p.id === 'anthropic')!, id: 'prov-api', name: 'Anthropic API', defaultModel: 'haiku' },
      ...PRESET_PROVIDERS.filter((p) => !['claude-cli', 'anthropic'].includes(p.id))
    ].map((p) => [p.id, p])
  )
  if (empty) {
    providerStore.clear()
    for (const p of PRESET_PROVIDERS) providerStore.set(p.id, p)
  }
  const secretIds = new Set<string>(empty ? [] : ['prov-api'])
  let settings = { uiScale: 1, checkForUpdates: true, ...(empty ? {} : { defaultProviderId: 'prov-cli' }), integrations: { github: { enabled: true, apiUrl: 'https://api.github.com', auth: 'token', owners: [], ci: { watch: true, autoFix: true } }, notion: { enabled: false, apiUrl: 'https://api.notion.com/v1' }, typesafe: { enabled: true, apiUrl: 'https://api.typesafe.ai', model: 'jev-latest', planner: false, ci: false }, linear: { enabled: true, apiUrl: 'https://api.linear.app', teamKeys: [] }, slack: { enabled: false }, obsidian: { enabled: true, vaults: [{ id: 'movies-project', name: 'movies-project', path: '/home/dev/Documents/obsidian/movies-project' }] } } } as unknown as Settings
  if (empty) {
    const on = settings.integrations as unknown as Record<string, { enabled: boolean; vaults?: unknown[]; ci?: unknown }>
    for (const one of Object.values(on)) one.enabled = false
    on.obsidian!.vaults = []
    on.github!.ci = { watch: false, autoFix: false }
  }
  const listeners = new Set<() => void>()
  /** What a person wrote to each run's task in this preview. */
  const sentMessages = new Map<string, unknown[]>()
  const changed = (): void => listeners.forEach((l) => l())
  // The first project can run a task's app in this preview; the others show what a project without the command looks like.
  const first = projects[0]
  if (first) configs.set(first.id, { ...(configs.get(first.id) ?? defaultProjectConfig()), app: { command: 'npm run dev', url: 'http://localhost:5173' } })
  /** The task app running in each project of this preview (ADR-0134): one per project, as in the app. */
  const taskApps = new Map<string, { taskId: string; state: 'starting' | 'ready' }>()
  const appView = (p: string, t: string): TaskAppView => {
    const app = configs.get(p)?.app
    if (!app?.command) return { state: 'unavailable', detail: 'Set the command that starts the app in the project setup, under Environment.' }
    const row = tasks.find((x) => x.projectId === p && x.taskId === t)
    if (!row?.runId) return { ...app, state: 'unavailable', detail: 'This task has no worktree yet: it gets one when its run starts.' }
    if (row.worktreeRemoved) return { ...app, state: 'unavailable', detail: 'The worktree of this task is gone (it is removed once the task is merged or dropped).' }
    const running = taskApps.get(p)
    if (running?.taskId === t) return { ...app, state: running.state, output: `> ${app.command}\n\n  VITE ready in 412 ms\n  ➜  Local: ${app.url}/` }
    if (running) return { ...app, state: 'stopped', detail: `The app of ${running.taskId} is running. Starting this one stops it.` }
    return { ...app, state: 'stopped' }
  }

  const card = (p: { id: string; name: string; path: string }): ProjectCard => {
    const c = configs.get(p.id) ?? defaultProjectConfig()
    return { id: p.id, name: p.name, path: p.path, enabled: c.enabled, source: c.source.kind, ready: c.readyStates.length > 0 && !!c.stateMap.taken }
  }
  const board = (): WorkBoard => ({ projects: projects.map(card), tasks, evaluation, paused })
  const update = (projectId: string, taskId: string, patch: Partial<TaskRow>): void => {
    const row = tasks.find((t) => t.projectId === projectId && t.taskId === taskId)
    if (row) Object.assign(row, patch, { updatedAt: Date.now() })
    changed()
  }
  const watching = (): boolean => {
    const ci = (settings as unknown as { integrations: { github: { ci: { watch: boolean; autoFix: boolean } } } }).integrations.github.ci
    return ci.watch && ci.autoFix
  }
  const checklist = (id: string): ChecklistItem[] => {
    const c = configs.get(id) ?? defaultProjectConfig()
    return [
      // The same items, ids, labels and hints as the app's own checklist (`setup.checklist` in the edition's services).
      { id: 'github', label: 'GitHub is connected', ok: true },
      { id: 'checks', label: 'Following and fixing pull request checks is on', ok: watching(), ...(watching() ? {} : { hint: 'Settings → Integrations → GitHub: follow and fix the checks of the pull requests it opens.' }) },
      { id: 'source', label: sourceCheckLabel(c.source.kind), ok: true },
      ...(followUpTool(c) !== c.source.kind ? [{ id: 'follow-ups', label: followUpCheckLabel(followUpTool(c)), ok: true }] : []),
      { id: 'typesafe', label: 'TypeSafe is connected (sizes, review topics)', ok: true },
      { id: 'remote', label: 'The folder is a git repository with a GitHub remote', ok: true },
      { id: 'integration', label: `The branch "${c.integrationBranch}" exists`, ok: branches.includes(c.integrationBranch), ...(branches.includes(c.integrationBranch) ? {} : { hint: 'Create it from the setup: nothing starts without an integration branch.' }) },
      { id: 'ready', label: 'A ready state is chosen', ok: c.readyStates.length > 0 },
      { id: 'taken', label: 'The state for "work started" is chosen', ok: !!c.stateMap.taken },
      { id: 'env', label: 'Every key the project needs has a usable value', ok: envOf(id).missing.length === 0, ...(envOf(id).missing.length ? { hint: `Missing: ${envOf(id).missing.join(', ')}` } : {}) }
    ]
  }

  const envOf = (id: string): EnvView => {
    const overrides = (configs.get(id) ?? defaultProjectConfig()).envOverrides
    const without = (names: string[]): string[] => names.filter((n) => !overrides.includes(n))
    return { files: ['.env'], present: ['DATABASE_URL', 'STRIPE_KEY', 'PORT'], required: ['DATABASE_URL', 'STRIPE_KEY', 'PORT', 'SENTRY_DSN'], missing: without(['SENTRY_DSN']), suspectedProd: without(['STRIPE_KEY']), overrides }
  }

  const quality = createPreviewQuality()
  const integrationKeys = new Set<string>(empty ? [] : ['github', 'linear', 'typesafe'])
  const integrationStatus = (kind: IntegrationKind): IntegrationStatus => {
    const enabled = (settings.integrations as unknown as Record<string, { enabled: boolean }>)[kind]?.enabled ?? false
    const hasSecret = integrationKeys.has(kind)
    const configured = hasSecret || (kind === 'github' && settings.integrations.github.auth === 'gh')
    return { kind, enabled, configured, hasSecret, detail: !enabled ? 'It is switched off.' : configured ? 'A key is saved. Press Test connection to verify it.' : 'No key is saved yet.', warnings: [] }
  }
  const api: AutopilotApi = {
    quality: { status: quality.status, setup: quality.setup, stop: quality.stop },
    app: {
      info: async () => ({ version: '0.1.0-mock', platform: 'linux', secretBackend: options.weakKeyring ? 'basic-text' : 'os-keychain', dataDir: '/home/dev/.config/Forgeloop Autopilot/data' }),
      doctor: async () => {
        const usable = [...providerStore.values()].filter((p) => p.enabled && p.added !== false && (p.command === undefined ? !p.requiresKey || secretIds.has(p.id) : p.command !== 'claude' || !empty))
        return [
          { id: 'providers', label: 'AI provider', status: usable.length ? 'ok' : 'fail', detail: usable.length ? `${usable.length} usable: ${usable.map((p) => p.name).join(', ')}.` : 'No enabled provider is ready to use.', ...(usable.length ? {} : { fix: 'Open Settings → Providers: paste an API key, or enable a CLI you have installed.' }) },
          ...[...providerStore.values()].filter((p) => p.enabled && p.added !== false && p.command).map((p) => (usable.includes(p) ? { id: `cli:${p.id}`, label: `${p.name} (CLI)`, status: 'ok' as const, detail: `Found at /usr/local/bin/${p.command}.` } : { id: `cli:${p.id}`, label: `${p.name} (CLI)`, status: 'warn' as const, detail: `The command "${p.command}" was not found on PATH or in the usual install folders.`, fix: 'Install it and log in once in a terminal.' })),
          { id: 'git', label: 'Git', status: 'ok', detail: 'git version 2.45.2' },
          ...INTEGRATIONS.map(integrationStatus).filter((s) => s.enabled).map((s) => ({ id: s.kind, label: s.kind === 'github' ? 'GitHub' : s.kind === 'typesafe' ? 'TypeSafe' : s.kind === 'linear' ? 'Linear' : 'Notion', status: s.configured ? ('ok' as const) : ('warn' as const), detail: s.detail }))
        ]
      },
      resetAll: async () => undefined,
      // The browser preview has no second app (`?sibling=missing`, `?sibling=fails`).
      ...previewSibling('Forgeloop', siblingSearch),
    },
    providers: {
      list: async () => [...providerStore.values()].map((p) => ({ ...p, hasSecret: secretIds.has(p.id) })) as never,
      save: async (p) => (providerStore.set(p.id, p), { ...p, hasSecret: secretIds.has(p.id) }) as never,
      delete: async (id) => void providerStore.delete(id),
      setSecret: async (id) => (secretIds.add(id), { id, hasSecret: true }) as never,
      clearSecret: async (id) => (secretIds.delete(id), { id, hasSecret: false }) as never,
      test: async (id) => (options.testsFail ? { ok: false, message: 'The service answered 401: invalid x-api-key.' } : providerStore.get(id)?.requiresKey && !secretIds.has(id) ? { ok: false, message: 'No API key is saved for this provider.' } : { ok: true, message: 'Answered in 410 ms.', latencyMs: 410 }),
      listModels: async (id) => ({ ok: true, models: providerStore.get(id)?.models ?? [], source: 'stored' })
    },
    integrations: {
      status: async () => INTEGRATIONS.map(integrationStatus),
      setSecret: async (kind) => (integrationKeys.add(kind), integrationStatus(kind)),
      clearSecret: async (kind) => (integrationKeys.delete(kind), integrationStatus(kind)),
      // As the service answers: a key that was refused is still `configured`, and only a test that worked names an account.
      test: async (kind) => {
        const status = integrationStatus(kind)
        if (!status.enabled || !status.configured) return status
        return options.testsFail ? { ...status, detail: 'The service rejected the key (HTTP 401).', fix: 'Create a new key and save it here.' } : { ...status, account: 'dev@example.com', detail: 'Connected as dev@example.com.' }
      }
    },
    settings: {
      get: async () => settings,
      set: async (patch) => ((settings = { ...settings, ...patch } as Settings), settings)
    },
    updates: {
      status: async (): Promise<UpdateStatus> => ({ mode: 'in-place', currentVersion: '0.1.0-mock', state: { kind: 'up-to-date' }, releaseUrl: 'https://github.com/nevespvasco/forgeloop/releases' }),
      check: async () => ({ mode: 'in-place', currentVersion: '0.1.0-mock', state: { kind: 'up-to-date' }, releaseUrl: 'https://github.com/nevespvasco/forgeloop/releases' }),
      install: async () => undefined
    },
    spend: {
      today: async () => world.today,
      allowance: async () => options.readsFail ? Promise.reject(new Error('The file could not be read.')) : world.allowance
    },
    autonomy: { paused: async () => paused, setPaused: async (p) => ((paused = p), changed()) },
    project: { pickDirectory: async () => '/home/dev/new-project' },
    runs: {
      get: async (id) => runs.get(id) ?? null,
      events: async (id) => {
        // What a person wrote stays; a working task also shows the heads-up the app would have sent by now.
        const own = sentMessages.get(id) ?? []
        const working = tasks.find((x) => x.runId === id)?.phase === 'working'
        const notice = working ? [{ seq: 1, ts: Date.now(), runId: id, type: 'run.notice', kind: 'tokens', message: 'This task has used 1.3M tokens in 16 min. Nothing was stopped: write to it, pause it, or let it go on.', tokens: 1_300_000, elapsedMs: 960_000 }] : []
        // The task whose specs could not start keeps what each round found, as a real run does.
        const rounds = runs.get(id)?.error === MOCK_ADDRESS_STOP ? MOCK_ADDRESS_ROUNDS.map((r, n) => ({ seq: 10 + n, ts: Date.now(), runId: id, type: 'verification.round', path: 'verify', ...r })) : []
        // The task held for a person: its reviewer did not agree in the last round, though its step ended well.
        const run = runs.get(id)
        const held = run?.stepRuns.find((s) => s.loopEnd?.held)?.loopEnd?.held
        const last = Math.max(0, ...(run?.stepRuns ?? []).map((s) => (s.path.startsWith('verify#') ? (s.iteration ?? 0) : 0)))
        const disagreed = held ? [{ seq: 20, ts: Date.now(), runId: id, type: 'verification.round', path: 'verify', round: last, results: held.map((h) => ({ category: h.category, verdict: 'fail', findings: h.findings })) }] : []
        return [...notice, ...rounds, ...disagreed, ...own] as never
      }
    },
    failures: {
      patterns: async () => empty ? [] : [
        { signature: 'verification-failed|review|x', kind: 'verification-failed', stepTitle: 'Code review', runs: ['run_a', 'run_b', 'run_c', 'run_d'], message: 'Verification did not pass: Code review still failing after 4 rounds.', lastAt: Date.now() - 3_600_000, resolved: false }
      ]
    },
    work: {
      board: async () => board(),
      evaluateNow: async () => evaluation,
      stopTask: async (p, t) => update(p, t, { phase: 'paused', reason: 'Stopped by you.' }),
      setTaskSize: async (p, t, size) => void update(p, t, { size }),
      steerTask: async (p, t, message) => {
        const runId = tasks.find((x) => x.projectId === p && x.taskId === t)?.runId
        if (runId && message.trim()) sentMessages.set(runId, [...(sentMessages.get(runId) ?? []), { seq: 100, ts: Date.now(), runId, type: 'run.steer', state: 'queued', text: message.trim().slice(0, 2000) }])
        // As the app does: a working task reads it at its next step; a stopped one goes on with it.
        const row = tasks.find((x) => x.projectId === p && x.taskId === t)
        if (!message.trim()) throw new Error('The message is empty.')
        if (paused && row && row.phase !== 'working') throw new Error(PAUSED)
        if (row?.phase === 'paused' || row?.phase === 'blocked') update(p, t, { phase: row.pullRequest ? 'waiting-checks' : 'working', reason: undefined })
        else if (row?.phase !== 'working') throw new Error('This task is not running, so there is nothing to write to.')
      },
      resumeTask: async (p, t) => {
        if (paused) throw new Error(PAUSED)
        // As the app does (ADR-0113): a task with a pull request has its checks looked at again; one without goes on with the run that stopped.
        const row = tasks.find((x) => x.projectId === p && x.taskId === t)
        const stopped = row?.runId ? runs.get(row.runId)?.status : undefined
        const goesOn = !row?.pullRequest && !row?.worktreeRemoved && (stopped === 'failed' || stopped === 'cancelled')
        if (row?.phase === 'waiting-prerequisite') return void update(p, t, { phase: 'queued', reason: 'Started again on the base as it is now.', waitsFor: undefined, resumes: 0 })
        update(p, t, { phase: row?.pullRequest ? 'waiting-checks' : goesOn ? 'working' : 'queued', reason: undefined })
      },
      acceptInherited: async (p, t) => {
        if (paused) throw new Error(PAUSED)
        const row = tasks.find((x) => x.projectId === p && x.taskId === t)
        if (row?.phase === 'waiting-prerequisite') update(p, t, { phase: 'queued', reason: 'Started again with the checks that fail on the base taken as known.', waitsFor: undefined })
      },
      setProjectEnabled: async (id, enabled) => {
        const c = configs.get(id) ?? defaultProjectConfig()
        if (enabled) await api.setup.save(id, { ...c, enabled })
        configs.set(id, { ...c, enabled })
        changed()
      },
      usage: async () => usageHistory({ runs: options.noPrices ? summaries.map((r) => ({ ...r, usage: { ...r.usage, costUsd: 0 } })) : summaries, rows: tasks, projects, now: Date.now() })
    },
    taskApp: {
      status: async (p, t) => appView(p, t),
      start: async (p, t) => {
        const view = appView(p, t)
        if (view.state === 'unavailable') throw new Error(view.detail)
        taskApps.set(p, { taskId: t, state: 'starting' })
        await new Promise((resolve) => setTimeout(resolve, 1200))
        if (taskApps.get(p)?.taskId === t) taskApps.set(p, { taskId: t, state: 'ready' })
        return appView(p, t)
      },
      stop: async (p, t) => {
        if (taskApps.get(p)?.taskId === t) taskApps.delete(p)
        return appView(p, t)
      },
      open: async (p, t) => {
        if (taskApps.get(p)?.taskId !== t || taskApps.get(p)?.state !== 'ready') throw new Error('The app of this task is not running.')
      }
    },
    setup: {
      addProject: async (path) => {
        const p = { id: `p${projects.length + 1}`, name: path.split('/').pop() ?? path, path }
        projects.push(p)
        configs.set(p.id, defaultProjectConfig())
        changed()
        return card(p)
      },
      removeProject: async (id) => {
        projects.splice(projects.findIndex((p) => p.id === id), 1)
        configs.delete(id)
        changed()
      },
      get: async (id) => configs.get(id) ?? defaultProjectConfig(),
      save: async (id, config) => {
        const ci = (settings.integrations.github as { ci?: { watch?: boolean; autoFix?: boolean } }).ci
        if (config.enabled && (!ci?.watch || !ci?.autoFix)) throw new Error('Turn on "Follow and fix the checks" in Settings → Integrations → GitHub: without it a failing check is never fixed.')
        if (config.enabled && (config.readyStates.length === 0 || !config.stateMap.taken)) throw new Error('Say which state of your tasks means "ready". Choose the state a task moves to when work starts, so you can see it in your tracker.')
        const problems = appIssues(config.app)
        if (problems.length) throw new Error(problems.join(' '))
        configs.set(id, normalizeApp(config))
        changed()
        return card(projects.find((p) => p.id === id) as { id: string; name: string; path: string })
      },
      checklist: async (id) => checklist(id),
      env: async (id) => envOf(id),
      setEnvOverride: async (id, key) => {
        const c = configs.get(id) ?? defaultProjectConfig()
        configs.set(id, { ...c, envOverrides: [...new Set([...c.envOverrides, key])] })
        return envOf(id)
      },
      clearEnvOverride: async (id, key) => {
        const c = configs.get(id) ?? defaultProjectConfig()
        configs.set(id, { ...c, envOverrides: c.envOverrides.filter((k) => k !== key) })
        return envOf(id)
      },
      commands: async () => ({ source: 'package.json', install: 'npm ci', lint: 'npm run lint', test: 'npm test', extraTests: ['npm run test:e2e', 'npm run test:e2e:mobile'], changedSpecs: 'npm run test:e2e -- <changed specs>' }),
      suggestApp: async () => ({ command: 'npm run dev', url: 'http://localhost:5173' }),
      branches: async () => [...branches],
      createIntegrationBranch: async (_id, name) => (branches.push(name), [...branches]),
      promotionChoices: async () => [{ signal: { kind: 'deployment', environment: 'production' }, label: 'A GitHub deployment to "production"', suggested: true }, { signal: { kind: 'none' }, label: 'Do not follow it. The task ends at the merge into the integration branch.', suggested: false }],
      sourceStates: async () => ['Backlog', 'Ready', 'In progress', 'In review', 'Testing', 'Blocked', 'Done']
    },
    onRunEvent: () => () => undefined,
    onUpdateStatus: () => () => undefined,
    onWorkChanged: (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
    setUnsaved: () => undefined // a browser tab has no main process to ask
  }
  return api
}
