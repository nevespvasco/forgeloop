import type { AutopilotApi, ChecklistItem, EvaluationView, ProjectCard, WorkBoard } from '@autopilot/shared/api'
import { defaultProjectConfig, type EditionProjectConfig, type TaskRow } from '@autopilot/shared/types'
import type { Run, Settings, StepRun, UpdateStatus } from '@shared/domain'
import { taskRequestId, usageHistory, type UsageRun } from '@autopilot/shared/usage'

/**
 * An in-memory `AutopilotApi` for `npm run dev:ui:autopilot` (ADR-0093): a project, a few tasks in every phase, one run to draw.
 * It keeps the same rules the app does where a screen depends on them (a project cannot be switched on without its setup).
 */

const now = Date.now()
const minutes = (n: number): number => now - n * 60_000

export function createMockApi(): AutopilotApi {
  const configs = new Map<string, EditionProjectConfig>()
  const projects: { id: string; name: string; path: string }[] = [
    { id: 'p1', name: 'billing-api', path: '/home/dev/billing-api' },
    { id: 'p2', name: 'web-app', path: '/home/dev/web-app' }
  ]
  configs.set('p1', { ...defaultProjectConfig(), enabled: true, readyStates: ['Ready'], stateMap: { taken: 'In progress', 'pr-opened': 'In review', 'merged-integration': 'Testing', promoted: 'Done', blocked: 'Blocked' } })
  configs.set('p2', { ...defaultProjectConfig(), enabled: true, readyStates: ['Ready'], stateMap: { taken: 'In progress', 'pr-opened': 'In review', 'merged-integration': 'Testing', promoted: 'Done', blocked: 'Blocked' } })
  const branches = ['main', 'develop', 'feature/old']
  let paused = false
  let settings = { uiScale: 1, integrations: { github: { enabled: true, apiUrl: 'https://api.github.com', auth: 'token', owners: [], ci: { watch: true, autoFix: true } }, notion: { enabled: false, apiUrl: 'https://api.notion.com/v1' }, typesafe: { enabled: true, apiUrl: 'https://api.typesafe.ai', model: 'jev-latest', planner: false, ci: false }, linear: { enabled: true, apiUrl: 'https://api.linear.app', teamKeys: [] }, slack: { enabled: false } } } as unknown as Settings
  const listeners = new Set<() => void>()
  const changed = (): void => listeners.forEach((l) => l())

  const tasks: TaskRow[] = [
    { projectId: 'p1', taskId: 'ENG-41', title: 'Retry failed invoice webhooks', phase: 'working', size: 'M', runId: 'run-1', agentState: 'In progress', updatedAt: minutes(3) },
    { projectId: 'p1', taskId: 'ENG-38', title: 'Add pagination to the invoices endpoint', phase: 'waiting-review', size: 'S', fixAttempts: 1, reviewersRequested: true, pullRequest: { repo: 'acme/billing-api', number: 212 }, pullRequestUrl: 'https://github.com/acme/billing-api/pull/212', reason: 'It needs an approval from a person.', updatedAt: minutes(25) },
    { projectId: 'p1', taskId: 'ENG-35', title: 'Fix rounding on refunds', phase: 'blocked', size: 'L', fixAttempts: 5, reason: 'Checks were still failing after 5 fix attempts.', pullRequest: { repo: 'acme/billing-api', number: 209 }, pullRequestUrl: 'https://github.com/acme/billing-api/pull/209', updatedAt: minutes(90) },
    { projectId: 'p1', taskId: 'ENG-44', title: 'Export invoices as CSV', phase: 'queued', size: 'XL', reason: 'Waiting for room in the allowance window.', updatedAt: minutes(5) },
    { projectId: 'p1', taskId: 'ENG-30', title: 'Rename the tax field', phase: 'merged', size: 'S', pullRequest: { repo: 'acme/billing-api', number: 201 }, pullRequestUrl: 'https://github.com/acme/billing-api/pull/201', updatedAt: minutes(600) },
    { projectId: 'p2', taskId: 'WEB-17', title: 'Dark mode for the settings page', phase: 'waiting-checks', size: 'M', fixAttempts: 2, pullRequest: { repo: 'acme/web-app', number: 88 }, pullRequestUrl: 'https://github.com/acme/web-app/pull/88', updatedAt: minutes(12) },
    { projectId: 'p2', taskId: 'WEB-12', title: 'Show the invoice status on the dashboard', phase: 'promoted', size: 'S', pullRequest: { repo: 'acme/web-app', number: 80 }, pullRequestUrl: 'https://github.com/acme/web-app/pull/80', updatedAt: minutes(3000) }
  ]
  // Thirty days of runs for the Usage screen, the same every time: a few task runs a day and, on some days, fixes for checks.
  const pastRuns: UsageRun[] = []
  for (let day = 0; day < 30; day++) {
    const task = tasks[day % tasks.length] as TaskRow
    const wave = 1 + Math.sin(day / 3) * 0.5
    for (let n = 0; n < 1 + (day % 3); n++) {
      const cost = Math.round((0.35 + ((day * 7 + n * 13) % 10) / 12) * wave * 100) / 100
      pastRuns.push({ id: `past-${day}-${n}`, startedAt: now - day * 86_400_000 - n * 3_600_000, usage: { inputTokens: Math.round(cost * 90_000), outputTokens: Math.round(cost * 22_000), costUsd: cost }, trigger: 'autopilot', projectId: task.projectId, requestId: taskRequestId(task.projectId, task.taskId) })
    }
    if (task.pullRequest && day % 4 === 1) {
      const cost = Math.round((0.2 + (day % 5) / 10) * 100) / 100
      pastRuns.push({ id: `fix-${day}`, startedAt: now - day * 86_400_000 - 7_200_000, usage: { inputTokens: Math.round(cost * 80_000), outputTokens: Math.round(cost * 15_000), costUsd: cost }, trigger: 'ci', projectId: task.projectId, origin: { ref: { source: 'github', kind: 'pr', repo: task.pullRequest.repo, number: task.pullRequest.number }, title: task.title, url: task.pullRequestUrl ?? '' } })
    }
  }
  const evaluation: EvaluationView = { at: now, remaining: 0.58, resetAt: now + 95 * 60_000, fits: 1, of: 2, started: [], deferred: [{ projectId: 'p1', taskId: 'ENG-44', reason: 'does-not-fit' }], notes: [] }

  const step = (path: string, title: string, kind: StepRun['kind'], status: StepRun['status'], at: number, took: number | undefined, extra: Partial<StepRun> = {}): StepRun =>
    ({ path, stepId: path.split('/').pop() as string, title, kind, status, output: '', startedAt: minutes(at), ...(took !== undefined ? { finishedAt: minutes(at) + took * 1000 } : {}), model: 'sonnet', ...extra }) as StepRun
  // The run's own snapshot of its factory: the steps the task page draws from the start, queued until they run.
  const spine = [
    { id: 'classify', title: 'Choose the checks', kind: 'plan' },
    { id: 'explore', title: 'Read the project in parallel', kind: 'parallel', steps: [{ id: 'explore_1', title: 'Reader 1', kind: 'plan' }, { id: 'explore_2', title: 'Reader 2', kind: 'plan' }] },
    { id: 'implement', title: 'Implement the task', kind: 'generate' },
    {
      id: 'verify', title: 'Verify until everything passes', kind: 'loop',
      steps: [
        { id: 'fixes', title: 'Fix what the last round found', kind: 'refine' },
        { id: 'baseline', title: 'Project checks', kind: 'command' },
        { id: 'security', title: 'Security review', kind: 'review' },
        { id: 'api', title: 'API review', kind: 'review' },
        { id: 'data', title: 'Data review', kind: 'review' }
      ]
    },
    { id: 'pr', title: 'Open the pull request', kind: 'pull-request' }
  ]
  const run = {
    id: 'run-1', factoryId: 'fac-1', startedAt: minutes(12), status: 'running', trigger: 'autopilot',
    factory: { id: 'fac-1', name: 'ENG-41 Retry failed invoice webhooks', steps: spine },
    stepRuns: [
      step('classify', 'Choose the checks', 'plan', 'succeeded', 12, 20, { output: 'security, api, data', model: 'haiku', usage: { inputTokens: 0, outputTokens: 0, costUsd: 0.01 } }),
      step('explore/explore_1', 'Reader 1', 'plan', 'succeeded', 11.6, 40, { output: 'Webhooks are sent from src/billing/webhooks.ts.', model: 'haiku', usage: { inputTokens: 0, outputTokens: 0, costUsd: 0.02 } }),
      step('explore/explore_2', 'Reader 2', 'plan', 'succeeded', 11.6, 46, { output: 'Retries today: none; failures are only logged.', model: 'haiku', usage: { inputTokens: 0, outputTokens: 0, costUsd: 0.02 } }),
      step('implement', 'Implement the task', 'generate', 'succeeded', 10.5, 300, { output: 'Added a retry queue with exponential backoff.', model: 'opus', usage: { inputTokens: 0, outputTokens: 0, costUsd: 0.24 } }),
      step('verify#1/fixes', 'Fix what the last round found', 'refine', 'skipped', 5.4, 1, { iteration: 1, output: 'Nothing to fix in the first round.' }),
      step('verify#1/baseline', 'Project checks', 'command', 'succeeded', 5.3, 90, { iteration: 1, output: 'exit code: 0' }),
      step('verify#1/security', 'Security review', 'review', 'running', 3.5, undefined, { iteration: 1, model: 'opus', output: 'Reading the signature check of the webhook endpoint…' })
    ],
    usage: { inputTokens: 48_000, outputTokens: 9_000, costUsd: 0.42 }
  } as unknown as Run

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
      // The same nine items, ids, labels and hints as the app's own checklist (`setup.checklist` in the edition's services).
      { id: 'github', label: 'GitHub is connected', ok: true },
      { id: 'checks', label: 'Following and fixing pull request checks is on', ok: watching(), ...(watching() ? {} : { hint: 'Settings → Integrations → GitHub: follow and fix the checks of the pull requests it opens.' }) },
      { id: 'source', label: `${c.source.kind === 'linear' ? 'Linear' : 'Notion'} is connected`, ok: true },
      { id: 'typesafe', label: 'TypeSafe is connected (sizes, review topics)', ok: true },
      { id: 'remote', label: 'The folder is a git repository with a GitHub remote', ok: true },
      { id: 'integration', label: `The branch "${c.integrationBranch}" exists`, ok: branches.includes(c.integrationBranch), ...(branches.includes(c.integrationBranch) ? {} : { hint: 'Create it from the setup: nothing starts without an integration branch.' }) },
      { id: 'ready', label: 'A ready state is chosen', ok: c.readyStates.length > 0 },
      { id: 'taken', label: 'The state for "work started" is chosen', ok: !!c.stateMap.taken },
      { id: 'env', label: 'Every key the project needs has a usable value', ok: false, hint: 'Missing: SENTRY_DSN' }
    ]
  }

  const api: AutopilotApi = {
    app: {
      info: async () => ({ version: '0.1.0-mock', platform: 'linux', secretBackend: 'os-keychain', dataDir: '/home/dev/.config/Forgeloop Autopilot/data' }),
      doctor: async () => [{ id: 'git', label: 'git', status: 'ok', detail: 'git 2.45 found' }, { id: 'cli', label: 'Claude CLI', status: 'warn', detail: 'Not on PATH', fix: 'Install it or add an API key.' }],
      resetAll: async () => undefined
    },
    providers: {
      list: async () => [{ id: 'prov-1', name: 'Claude CLI', kind: 'cli', enabled: true, description: '', defaultModel: 'sonnet', models: ['sonnet'], hasSecret: false } as never],
      save: async (p) => ({ ...p, hasSecret: false }) as never,
      delete: async () => undefined,
      setSecret: async (id) => ({ id, hasSecret: true }) as never,
      clearSecret: async (id) => ({ id, hasSecret: false }) as never,
      test: async () => ({ ok: true, message: 'Answered in 410 ms.' }),
      listModels: async () => ({ models: ['sonnet', 'opus', 'haiku'], source: 'stored' }) as never
    },
    integrations: {
      status: async () => (['github', 'linear', 'notion', 'typesafe'] as const).map((kind) => ({ kind, enabled: kind !== 'notion', configured: kind !== 'notion', hasSecret: kind !== 'notion', detail: kind === 'notion' ? 'Switched off.' : 'A key is saved. Press Test connection to verify it.', warnings: [] })),
      setSecret: async (kind) => ({ kind, enabled: true, configured: true, hasSecret: true, detail: 'Saved.', warnings: [] }),
      clearSecret: async (kind) => ({ kind, enabled: true, configured: false, hasSecret: false, detail: 'No key.', warnings: [] }),
      test: async (kind) => ({ kind, enabled: true, configured: true, hasSecret: true, account: 'dev@example.com', detail: 'Connected.', warnings: [] })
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
      today: async () => ({ since: minutes(600), all: { scope: 'all', name: 'All providers', costUsd: 1.84, tokens: 412_000, unpricedTokens: 0, runs: 6, limit: {} }, providers: [] }) as never,
      allowance: async () => [{ providerId: 'prov-1', name: 'Claude CLI', windows: [{ kind: 'five-hour', usedFraction: 0.42, resetsAt: new Date(now + 95 * 60_000).toISOString(), status: 'allowed', source: 'provider' }, { kind: 'weekly', usedFraction: 0.18, status: 'allowed', source: 'provider' }] }] as never
    },
    autonomy: { paused: async () => paused, setPaused: async (p) => ((paused = p), changed()) },
    project: { pickDirectory: async () => '/home/dev/new-project' },
    runs: { get: async (id) => (id === run.id ? run : null), events: async () => [] },
    work: {
      board: async () => board(),
      evaluateNow: async () => evaluation,
      stopTask: async (p, t) => update(p, t, { phase: 'paused', reason: 'Stopped by you.' }),
      resumeTask: async (p, t) => update(p, t, { phase: 'queued', reason: undefined }),
      setProjectEnabled: async (id, enabled) => {
        const c = configs.get(id) ?? defaultProjectConfig()
        configs.set(id, { ...c, enabled })
        changed()
      },
      usage: async () => usageHistory({ runs: pastRuns, rows: tasks, projects, now: Date.now() })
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
        configs.set(id, config)
        changed()
        return card(projects.find((p) => p.id === id) as { id: string; name: string; path: string })
      },
      checklist: async (id) => checklist(id),
      env: async () => ({ files: ['.env'], present: ['DATABASE_URL', 'STRIPE_KEY', 'PORT'], required: ['DATABASE_URL', 'STRIPE_KEY', 'PORT', 'SENTRY_DSN'], missing: ['SENTRY_DSN'], suspectedProd: ['STRIPE_KEY'], overrides: [] }),
      setEnvOverride: async () => ({ files: ['.env'], present: [], required: [], missing: [], suspectedProd: [], overrides: [] }),
      clearEnvOverride: async () => ({ files: ['.env'], present: [], required: [], missing: [], suspectedProd: [], overrides: [] }),
      commands: async () => ({ source: 'package.json', install: 'npm ci', lint: 'npm run lint', test: 'npm test' }),
      branches: async () => [...branches],
      createIntegrationBranch: async (_id, name) => (branches.push(name), [...branches]),
      promotionChoices: async () => [{ signal: { kind: 'deployment', environment: 'production' }, label: 'A GitHub deployment to "production"', suggested: true }, { signal: { kind: 'none' }, label: 'Do not follow it. The task ends at the merge into the integration branch.', suggested: false }],
      sourceStates: async () => ['Backlog', 'Ready', 'In progress', 'In review', 'Testing', 'Blocked', 'Done']
    },
    onRunEvent: () => () => undefined,
    onUpdateStatus: () => () => undefined,
    onWorkChanged: (listener) => (listeners.add(listener), () => void listeners.delete(listener))
  }
  return api
}
