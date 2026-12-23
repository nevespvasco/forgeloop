import { createPreviewQuality } from '@shared/quality-preview'
import { trimTrailingSlashes } from '@shared/paths'
import { previewSibling } from '@shared/sibling-helpers'
import { createFailureService, MemoryFailureStore } from '@core/failures'
import { createScoringService, MemoryScoreStore } from '@core/scoring'
import { AppError } from '@core/errors'
import { applyTemplateUpdate, templateFor, templateUpdateFor } from '@shared/template-updates'
import { createManagerService } from '@core/manager'
import type { ModelProvider } from '@core/providers/types'
import { MAX_FACTORY_VERSIONS, restoreFromVersion, travelingFingerprint, versionOf } from '@shared/factory-versions'
import { assistedPolicy } from '@shared/autonomy-helpers'
import type { BulkRunResult, FactoryApi } from '@shared/api'
import { SCHEMA_VERSION, WORKFLOW_FORMAT, isFactoryNameTaken, newId, priceFor, uniqueFactoryName, isCommandProvider, modelLevels } from '@shared/domain-helpers'
import { toImported } from '@shared/factory-portability'
import { FactoryExportSchema, FactorySchema, IntegrationKindSchema, ProviderConfigSchema, SettingsSchema, WorkItemRefSchema, type AppInfo, type ContextConfig, type DeviceInfo, type DoctorCheck, type Factory, type FactoryTemplate, type Project, type FileContent, type GitBranches, type GitStatus, type IntegrationKind, type IntegrationStatus, type ModelChoice, type ModelTier, type ProviderTierModels, type Run, type MemoryEntry, type ProviderView, type PublishPreview, type PublishRequest, type RunEvent, type ScheduleInfo, type Settings, type Step, type WorkItemRef, type WorkOrigin, type WorkSource } from '@shared/domain'
import { contextIgnore, globToRegExp, isSecretFile, type IgnoreMatcher } from '@shared/context-ignore'
import { cleanObsidianVaults, normalizeObsidianFolder, obsidianFolderProblem, obsidianVaultsProblem } from '@shared/obsidian-helpers'
import { buildObsidianAppend, buildObsidianNote } from '@shared/obsidian-publish'
import { workItemKey } from '@shared/work'
import { buildIssueDraft } from '@shared/follow-up-issue'
import { followUpBlocker, followUpsOf } from '@shared/follow-ups'
import { STANDARD_EXCLUDE } from '@shared/context-defaults'
import { applyFactoryDefaults } from '@shared/factory-defaults-helpers'
import { stripLocalLevelRows, stripLocalLevels, withPresetModels } from '@shared/model-presets'
import { resolveFactory, toStoredFactory, withCurrentModelChoice } from '@shared/project-helpers'
import { touchRecentProject } from '@shared/recent-projects-helpers'
import { ESTIMATE_SAMPLE, checkDailyLimits, estimateNextRun, mergeAllowance, plannedProviders, runDailyLimits, spendReport, type ProviderAllowance, type QuotaWindow, type SpendForecast, type SpendReport } from '@shared/spend'
import { apiUrlProblem } from '../lib/work'
import { nextRunTime } from '../lib/schedule'
import { flattenTree, MOCK_BINARY_FILES, MOCK_PROJECT_PATH, MOCK_TEMPLATES, mockFileContent, markIgnored, mockTree, pruneTree, seedFactories, seedMemory, seedProjects, seedProviders } from './mockData'
import { createMockCi } from './mockCi'
import { mockAppRun } from './mockAppRun'
import { MockRuns } from './mockHost'
import { extractArtifacts } from './mockRunner'
import { resolveStepModel } from '@shared/model-strategy'
import { currentLevels } from '../lib/levels'
import { detailFrom, MOCK_NOTION_DATABASE_ID, MOCK_NOTION_PARENT_ID, seedWork, syntheticSeed } from './mockWork'
import { createMockSkills } from './mockSkills'
import { createMockUpdates, mockUpdateScenario } from './mockUpdates'

/**
 * Complete in-memory implementation of `FactoryApi`. Everything resets on reload. Behaviours worth knowing:
 *  - a task containing the word "fail" makes the first generate step fail (then "Resume" works);
 *    "failing tests" makes `npm test` fail once
 *  - `?secret=basic-text|unavailable` changes the reported secret backend (and the setup checklist)
 *  - `?git=none` makes the project folder "not a git repository"
 *  - a commit message containing "hook-fail" simulates a failing pre-commit hook
 *  - branch names are validated like `git check-ref-format`
 *  - seeded factories show off command steps, parallel groups, conditions, retry gates, budgets and a schedule
 *  - `?github=off` / `?notion=off` start with that integration disabled and no token; `?github=error` / `?notion=error`
 *    make every call to it fail like a rejected token, so the per-source error banners can be seen
 *  - links pasted on the Work page work for any repository: unknown items get a generic description
 *  - a token starting with `ghp_` is treated as a classic token (and gets the broad-scope warning on "Test connection")
 *  - daily limits (cost and tokens, all providers and per provider) count today's mock runs with the same code core uses;
 *    set one low in Settings → Providers or on a provider to see the Task tab warning, then the refusal
 *  - `?update=none|error|manual|unsupported` changes what "Check for updates" finds (default: a new version that downloads)
 *  - "Save into project" and "Import from project folder" use an in-memory `.factory/flows` folder with one valid and one broken file
 */

const LATENCY_MS = 90
const latency = <T>(value: T, ms = LATENCY_MS): Promise<T> => new Promise((resolve) => window.setTimeout(() => resolve(value), ms))
const clone = <T>(value: T): T => structuredClone(value)

function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

function pickTextFile(): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'application/json,.json'
    input.addEventListener('cancel', () => resolve(null))
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (!file) resolve(null)
      else void file.text().then(resolve)
    })
    input.click()
  })
}

const MOCK_GIT_CHANGES = [
  { path: 'src/routes/orders.ts', code: ' M' },
  { path: 'docs/architecture.md', code: ' M' },
  { path: 'notes/todo.md', code: '??' }
]

function randomSha(): string {
  return Array.from({ length: 7 }, () => Math.floor(Math.random() * 16).toString(16)).join('')
}

/** Mirrors the messages `git check-ref-format` style validation would give. */
function validateBranchName(name: string, existing: ReadonlySet<string>): string | undefined {
  if (name === '') return 'A branch name is required.'
  if (/\s/.test(name)) return 'Branch names cannot contain spaces.'
  if (name.startsWith('-')) return 'Branch names cannot start with a dash.'
  if (name.includes('..')) return 'Branch names cannot contain "..".'
  if (/[~^:?*[\\]/.test(name)) return 'Branch names cannot contain ~ ^ : ? * [ or \\.'
  if (name.startsWith('/') || name.endsWith('/') || name.includes('//')) return 'Branch names cannot start or end with "/" or contain "//".'
  if (name.endsWith('.') || name.endsWith('.lock')) return 'Branch names cannot end with "." or ".lock".'
  if (existing.has(name)) return `A branch named "${name}" already exists.`
  return undefined
}

function secretBackend(): AppInfo['secretBackend'] {
  const requested = new URLSearchParams(window.location.search).get('secret')
  return requested === 'basic-text' || requested === 'unavailable' ? requested : 'os-keychain'
}

function reidentify(steps: readonly Step[]): Step[] {
  return steps.map((s) => ({ ...clone(s), ...(s.steps ? { steps: reidentify(s.steps) } : {}) }))
}

/** `?fresh=1`: no factories, runs or memory, like a first launch, so empty states and onboarding can be looked at. */
/** `?many=1`: a dozen projects with dozens of factories and a few hundred runs, to look at the tree and History at scale. */
const manyStart = (): boolean => new URLSearchParams(window.location.search).get('many') === '1'
const freshStart = (): boolean => new URLSearchParams(window.location.search).get('fresh') === '1'

const sourceMode = (name: string): string | null => new URLSearchParams(window.location.search).get(name)

/** Small stable hash so a preview can be matched to what is sent. */
function digestOf(text: string): string {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0
  return `mock-${(h >>> 0).toString(16)}`
}

const MOCK_FLOW_DIR = '.factory/flows'
const BROKEN_FLOW = { file: `${MOCK_FLOW_DIR}/broken.flow.json`, error: 'factory.steps[1].kind: Invalid option: expected one of "plan" | "generate" | "review" | "refine" | "test" | "document" | "custom" | "loop" | "command" | "parallel" (line 14).' }

let mockPaused = false

const INTEGRATION_LABELS: Record<IntegrationKind, string> = { github: 'GitHub', notion: 'Notion', typesafe: 'TypeSafe', linear: 'Linear', slack: 'Slack', obsidian: 'Obsidian' }
/** What the secret is called to a person: Slack's is a webhook URL. */
const CREDENTIAL_WORD: Record<IntegrationKind, string> = { github: 'token', notion: 'token', typesafe: 'API key', linear: 'API key', slack: 'webhook URL', obsidian: 'vault folder' }
const MOCK_SLACK_WEBHOOK = 'https://hooks.slack.com/services/tmockid/bmockid/placeholder0'

const siblingSearch = (): string => (typeof window === 'undefined' ? '' : (window.location?.search ?? ''))

export function createMockApi(): FactoryApi {
  const fresh = freshStart()
  const factories = new Map((fresh ? [] : seedFactories()).map((f) => [f.id, f]))
  /** Earlier shapes of each factory, as the real app keeps them next to the factory file. */
  const factoryVersions = new Map<string, Factory[]>()
  /** Templates the user saved from a factory (the real app keeps one file each). */
  const customTemplates = new Map<string, FactoryTemplate>()
  const projects = new Map<string, Project>((fresh ? [] : seedProjects()).map((p) => [p.id, p]))
  const many = !fresh && manyStart()
  if (many) {
    const base = seedFactories()[1]
    const names = ['Atlas', 'Beacon', 'Cobalt', 'Delta', 'Ember', 'Fjord', 'Granite', 'Harbor', 'Iris', 'Juniper', 'Kestrel', 'Lumen']
    const jobs = ['Bug triage', 'Release notes', 'PR review', 'Refactor module', 'Write tests', 'Docs sweep', 'Dependency bump', 'Perf audit']
    names.forEach((name, i) => {
      const id = `prj_many_${i}`
      const now = Date.now()
      projects.set(id, { id, name, path: `/home/dev/projects/${name.toLowerCase()}`, context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true }, templateIds: [], createdAt: now - i * 86_400_000, updatedAt: now })
      jobs.slice(0, 3 + (i % 6)).forEach((job, j) => {
        const fid = `fac_many_${i}_${j}`
        factories.set(fid, { ...(base as Factory), id: fid, name: `${name}: ${job}`, projectId: id, pinned: false, createdAt: now - j * 3_600_000, updatedAt: now - (i * 10 + j) * 3_600_000 })
      })
    })
  }
  const providers = new Map<string, ProviderView>(seedProviders().map((p) => [p.id, p]))
  const saveMockMemory = (entry: Omit<MemoryEntry, 'id' | 'createdAt'> & { id?: string }): MemoryEntry => {
    const id = entry.id ?? newId('mem')
    const saved: MemoryEntry = { ...entry, id, createdAt: memory.get(id)?.createdAt ?? Date.now() }
    memory.set(id, saved)
    return saved
  }
  const memory = new Map<string, MemoryEntry>((fresh ? [] : seedMemory()).map((m) => [m.id, m]))
  const githubOff = sourceMode('github') === 'off'
  const notionOff = sourceMode('notion') === 'off'
  const linearOff = sourceMode('linear') === 'off'
  const slackOff = sourceMode('slack') === 'off'
  const obsidianOff = sourceMode('obsidian') === 'off'
  let settings: Settings = SettingsSchema.parse({
    defaultProviderId: 'anthropic',
    ...(fresh ? {} : { recentProjects: [
      { path: MOCK_PROJECT_PATH, lastUsedAt: Date.now() - 3_600_000 },
      { path: '/home/dev/projects/billing-service', lastUsedAt: Date.now() - 2 * 86_400_000 },
      { path: '/home/dev/work/marketing-site', lastUsedAt: Date.now() - 9 * 86_400_000 }
    ] }),
    integrations: {
      github: { enabled: !githubOff },
      notion: { enabled: !notionOff, databaseId: MOCK_NOTION_DATABASE_ID, parentPageId: MOCK_NOTION_PARENT_ID },
      linear: { enabled: !linearOff, teamKeys: [] },
      slack: { enabled: !slackOff },
      obsidian: { enabled: !obsidianOff, vaults: fresh ? [] : [{ id: 'notes', name: 'Notes', path: '/home/dev/Documents/Notes', publishFolder: 'Forgeloop', inboxFolder: 'Tasks', readyValues: ['ready'] }] }
    }
  })
  /** Obsidian has no credential: a vault is a folder, so its entry here is never set. */
  const secrets: Record<IntegrationKind, string | undefined> = { github: githubOff ? undefined : 'github_pat_mock', notion: notionOff ? undefined : 'secret_mock', typesafe: undefined, linear: linearOff ? undefined : 'lin_api_mock', slack: slackOff ? undefined : MOCK_SLACK_WEBHOOK, obsidian: undefined }
  const tested: Partial<Record<IntegrationKind, { account: string; warnings: string[] }>> = {}
  const seeds = seedWork()
  const seedFor = (ref: WorkItemRef) => seeds.find((s) => workItemKey(s.item.ref) === workItemKey(ref)) ?? syntheticSeed(ref)
  const projectFlows = new Map<string, string>()
  const appliedFiles = new Set<string>()
  const fileContents = new Map<string, string>()
  const gitDisabled = new URLSearchParams(window.location.search).get('git') === 'none'
  const git = {
    branch: 'main',
    head: '3f9a2c1',
    branches: new Set(['main', 'develop']),
    changes: MOCK_GIT_CHANGES.map((c) => ({ ...c })),
    /** Remote-tracking branches of `origin`; a fetch adds one. */
    remote: new Set(['main', 'develop', 'feature/login'])
  }

  const treeFiles = (ignored?: IgnoreMatcher): string[] =>
    flattenTree(pruneTree(mockTree(MOCK_PROJECT_PATH), ignored))
      .filter((n) => n.type === 'file')
      .map((n) => n.path)

  /** The real matcher over the mock tree, so the mock honours the app list, a factory's switches and its excludes like the app does. */
  const ignoreFor = (scope: Partial<Pick<ContextConfig, 'exclude' | 'disabledDefaults'>> = {}): IgnoreMatcher =>
    contextIgnore({ exclude: scope.exclude ?? [], disabledDefaults: scope.disabledDefaults }, settings.contextIgnore)

  const mockSkills = createMockSkills(() => settings)
  const failures = createFailureService({ store: new MemoryFailureStore(), saveMemory: async (entry) => saveMockMemory(entry) })
  const failureManager = createManagerService({
    failures,
    runs: { get: (id) => engine.store.get(id) },
    // The preview has no model to ask: a canned, plausible diagnosis, so the card and the fix can be tried.
    resolve: async () => ({ provider: cannedManagerProvider() }),
    resumeWithFeedback: (runId, fix) => engine.manager.resumeWithFeedback(runId, fix)
  })
  // Rubric scoring (ADR-0147) with the real service: the preview has no model, so a canned scorer picks the label the rubric's run text names.
  const scoring = createScoringService({
    store: new MemoryScoreStore(),
    resolve: async () => ({ provider: cannedScorerProvider(), providerId: 'mock', model: 'mock-scorer' }),
    limitReached: async () => false
  })
  const engine = new MockRuns({
    onRunFinished: async (run) => {
      await failures.record(run, run.factory.projectId)
      void scoring.scoreRun(run)
    },
    getFactory: (id) => {
      const f = factories.get(id)
      return f ? withPresetModels(effective(f), settings.savedPresets, settings.builtInPresetModels) : null
    },
    settings: () => settings,
    providerName: (id) => (id ? providers.get(id)?.name : undefined),
    pickProvider: (selector, factory) => {
      const all = [...providers.values()]
      const resolution = resolveStepModel({
        step: { kind: selector.kind, providerId: selector.providerId, model: selector.model, ...(selector.tier ? { tier: selector.tier } : {}) },
        ...(selector.escalate ? { escalate: true } : {}),
        override: selector.override,
        factory,
        providerTierModels: selector.providerTierModels === null ? undefined : (selector.providerTierModels ?? settings.providerTierModels),
        levels: currentLevels(),
        defaultProviderId: settings.defaultProviderId,
        providers: all
      })
      // `auto`: the mock's "first ready provider" is simply the first enabled one.
      const fallback = resolution.providerId ? undefined : all.find((p) => p.enabled)
      const providerId = resolution.providerId ?? fallback?.id ?? 'mock'
      const provider = providers.get(providerId)
      return { providerId, providerName: provider?.name ?? providerId, model: resolution.model ?? (fallback?.defaultModel || undefined), source: resolution.source, ...(providerId === 'claude-cli' ? { supportsCommandAccess: true, canEditProject: true } : {}), ...(provider?.pricing ? { pricing: provider.pricing } : {}) }
    },
    skills: (names, allowUser) => mockSkills.resolve(names, allowUser),
    memoryText: (factoryId) =>
      [...memory.values()]
        .filter((m) => m.scope === 'global' || m.scope === factoryId || m.scope === `project:${factories.get(factoryId)?.projectId}`)
        .map((m) => `- ${m.title}: ${m.text}`)
        .join('\n'),
    itemText: (origin) => (origin ? detailFrom(seedFor(origin.ref)).text : ''),
    resolveOrigin: async (origin) => {
      const ref = WorkItemRefSchema.parse(origin)
      requireIntegration(ref.source)
      return originFor(ref)
    },
    providerTierModels: () => settings.providerTierModels,
    dailyLimits: () => runDailyLimits(settings, [...providers.values()]),
    assertDailyLimits: async (factory, override, tiers) => assertDailyLimits(factory, override, tiers),
    followChecks: async (ref, autoFix, factoryId) => {
      const ci = settings.integrations.github.ci
      if (!settings.integrations.github.enabled || !ci?.watch) return undefined
      const fix = autoFix && ci.autoFix
      await ciApi().watchPr(ref, { autoFix: fix, factoryId })
      return { autoFix: fix, factoryId }
    }
  })

  // Archiving and cleaning up (ADR-0044). A run that is still active is never touched.
  const bulkRuns = (ids: string[], act: (id: string) => boolean): BulkRunResult => {
    let done = 0
    let skipped = 0
    for (const id of new Set(ids)) {
      let ok = false
      try {
        ok = !engine.isActive(id) && act(id)
      } catch {
        ok = false
      }
      if (ok) done += 1
      else skipped += 1
    }
    return { done, skipped }
  }
  const removeRuns = (ids: string[], mode: 'delete' | 'archive'): void => {
    bulkRuns(ids, mode === 'delete' ? (id) => (engine.delete(id), true) : (id) => engine.setArchived(id, Date.now()))
  }

  const listeners = new Set<(event: RunEvent) => void>()
  engine.onEvent((event) => listeners.forEach((l) => l(event)))

  // A few finished runs so History is populated on first load: a success, a failure (to try Resume) and a scheduled run.
  // They are the real engine's own runs, finished at once with every gate answered, then dated back in time. Reads wait for them.
  const first = factories.get('fac_feature')
  const second = factories.get('fac_bug')
  const third = factories.get('fac_notes')
  const seeding = (async () => {
    await Promise.resolve() // the rest of the mock is built first
    if (fresh) return
    if (first) await engine.seed(first.id, 'Add rate limiting to the public API', Date.now() - 5 * 3_600_000)
    if (second) await engine.seed(second.id, 'Orders endpoint fails with 500 when the cart is empty. This is a failure we see weekly.', Date.now() - 26 * 3_600_000)
    if (third) await engine.seed(third.id, third.schedule?.input ?? 'Summarise merged pull requests', Date.now() - 15 * 3_600_000, { trigger: 'schedule' })
    if (many) {
      const mine = [...factories.values()].filter((f) => f.id.startsWith('fac_many_'))
      for (let n = 0; n < 240; n++) {
        const f = mine[n % mine.length]
        if (f) await engine.seed(f.id, `Dummy task ${n + 1} for ${f.name}`, Date.now() - n * 47 * 60_000)
      }
    }
    // An older run the user already archived, so the Archived view is not empty in `dev:ui`.
    if (first) await engine.seed(first.id, 'Draft the release notes for 0.8', Date.now() - 9 * 86_400_000, { archivedAt: Date.now() - 8 * 86_400_000 })
  })().catch((error: unknown) => console.error('[mock] could not build the demo history', error))

  // A factory in a saved project uses its folder and settings live (ADR-0046); none of them are stored on the factory.
  const effective = (factory: Factory): Factory => (factory.projectId ? resolveFactory(factory, projects.get(factory.projectId)) : factory)

  const requireFactory = (id: string): Factory => {
    const factory = factories.get(id)
    if (!factory) throw new Error('Factory not found')
    return effective(factory)
  }

  /** The gallery as the app shows it: shipped templates the user did not replace, then theirs. */
  const galleryTemplates = (): FactoryTemplate[] => {
    const mine = [...customTemplates.values()].reverse()
    const replaced = new Set(mine.map((t) => t.replaces).filter((id): id is string => !!id))
    return [...MOCK_TEMPLATES.filter((t) => !replaced.has(t.id)), ...mine]
  }

  const store = (factory: Factory): Factory => {
    if (!factory.projectId || !projects.has(factory.projectId)) throw new Error('Choose a project for this factory.')
    const existing = factories.get(factory.id)
    if (existing?.projectId && existing.projectId !== factory.projectId) throw new Error('A factory stays in its project. Copy it to use it in another one.')
    const stored = toStoredFactory({ ...clone(factory), updatedAt: Date.now() })
    factories.set(stored.id, stored)
    return clone(effective(stored))
  }

  /** A copy, a template or an import never clashes with a name of the project (ADR-0047). */
  const freeName = (name: string, projectId: string | undefined, id?: string): string => uniqueFactoryName(name, [...factories.values()], projectId, id)

  const importFactory = (json: string, projectId: string): Factory => {
    let raw: unknown
    try {
      raw = JSON.parse(json)
    } catch {
      throw new Error('That is not valid JSON.')
    }
    const envelope = FactoryExportSchema.safeParse(raw)
    const parsed = envelope.success ? { success: true as const, data: envelope.data.factory } : FactorySchema.safeParse(raw)
    if (!parsed.success) throw new Error(`This is not a valid Forgeloop workflow: ${parsed.error.issues[0]?.message ?? 'unknown format'}`)
    // The same rules as the real importer: a fresh identity, no trust, no schedule, no secrets switched on.
    const imported = toImported(parsed.data, { newId: () => newId('factory'), knownProviderIds: new Set(providers.keys()) })
    return store({ ...imported, name: freeName(imported.name, projectId), projectId })
  }

  const viewProvider = (id: string): ProviderView => {
    const provider = providers.get(id)
    if (!provider) throw new Error('Provider not found')
    return provider
  }

  const doctor = (): DoctorCheck[] => {
    const usable = [...providers.values()].filter((p) => p.enabled && (isCommandProvider(p) ? !!p.command?.trim() : !p.requiresKey || p.hasSecret))
    const cli = providers.get('claude-cli')
    const backend = secretBackend()
    return [
      usable.length > 0
        ? { id: 'providers', label: 'AI providers', status: 'ok', detail: `${usable.length} ready: ${usable.map((p) => p.name).join(', ')}.` }
        : {
            id: 'providers',
            label: 'AI providers',
            status: 'fail',
            detail: 'No provider is ready to run steps: none is enabled with an API key or a command.',
            fix: 'Open Settings → Providers, add an API key (or enable the Claude CLI), then re-check.'
          },
      cli?.enabled
        ? { id: 'cli-claude', label: 'Claude CLI', status: 'ok', detail: '`claude` found on PATH (2.1.4).' }
        : { id: 'cli-claude', label: 'Claude CLI', status: 'warn', detail: '`claude` is installed but the provider is disabled.', fix: 'Enable "Claude CLI" in Settings → Providers to use your subscription.' },
      { id: 'git', label: 'git', status: 'ok', detail: 'git 2.45.1 found on PATH. Needed for the Git panel, {{diff}} and committing applied files.' },
      ...(['github', 'notion', 'linear', 'slack', 'obsidian'] as const).flatMap<DoctorCheck>((kind) => {
        const status = integrationStatus(kind)
        if (!status.enabled) return []
        const label = INTEGRATION_LABELS[kind]
        if (kind === 'obsidian') return [{ id: kind, label, status: status.configured ? 'ok' : 'warn', detail: status.detail, ...(status.fix ? { fix: status.fix } : {}) }]
        if (!status.configured) return [{ id: kind, label, status: 'warn', detail: `${label} is turned on, but no ${CREDENTIAL_WORD[kind]} is stored.`, fix: `Add a ${label} ${CREDENTIAL_WORD[kind]} in Settings → Integrations, then test the connection.` }]
        if (sourceMode(kind) === 'error') return [{ id: kind, label, status: 'fail', detail: `${label} rejected the stored token (HTTP 401).`, fix: `Create a new ${label} token and paste it in Settings → Integrations.` }]
        return [{ id: kind, label, status: 'ok', detail: `${label} ${CREDENTIAL_WORD[kind]} stored; last test ${tested[kind] ? `succeeded as ${tested[kind]?.account}` : 'not run yet'}.` }]
      }),
      backend === 'os-keychain'
        ? { id: 'secrets', label: 'Secret storage', status: 'ok', detail: 'API keys are encrypted with the OS keychain.' }
        : backend === 'basic-text'
          ? { id: 'secrets', label: 'Secret storage', status: 'warn', detail: 'No keyring was found, so API keys are only lightly obfuscated on disk.', fix: 'Install and unlock gnome-keyring or kwallet, then restart Forgeloop.' }
          : { id: 'secrets', label: 'Secret storage', status: 'fail', detail: 'Secure storage is unavailable, so API keys cannot be saved.', fix: 'Use a CLI provider (no key needed) or fix your OS keychain.' }
    ]
  }

  const repoStatus = (): GitStatus =>
    gitDisabled ? { isRepo: false, changes: [] } : { isRepo: true, branch: git.branch, head: git.head, changes: git.changes.map((c) => ({ ...c })), ahead: 1, behind: 0 }

  const mockBranches = (): GitBranches =>
    gitDisabled
      ? { isRepo: false, remotes: [], branches: [] }
      : {
          isRepo: true,
          current: git.branch,
          upstream: 'origin/main',
          remotes: [{ name: 'origin', repo: 'acme/api' }],
          branches: [...git.remote].sort((a, b) => a.localeCompare(b)).map((branch) => ({ remote: 'origin', branch }))
        }

  const readMockFile = (file: string): FileContent => {
    if (MOCK_BINARY_FILES.has(file)) return { exists: true, binary: true }
    const written = fileContents.get(file)
    if (written !== undefined) return { exists: true, content: written }
    if (treeFiles().includes(file)) return { exists: true, content: mockFileContent(file) }
    return { exists: false }
  }

  const integrationStatus = (kind: IntegrationKind): IntegrationStatus => {
    if (kind === 'obsidian') {
      // Same words as core: a vault is "configured" when at least one folder is there (here, when one is listed).
      const { enabled, vaults } = settings.integrations.obsidian
      const base = { kind, hasSecret: false, configured: vaults.length > 0, warnings: [] as string[] }
      if (!enabled) return { ...base, enabled: false, detail: 'Obsidian is switched off. No vault is read or written.' }
      if (vaults.length === 0) return { ...base, enabled: true, detail: 'No vault is added yet.', fix: 'Add a vault folder in Settings → Integrations.' }
      return { ...base, enabled: true, detail: `${vaults.length} of ${vaults.length} ${vaults.length === 1 ? 'vault' : 'vaults'} found. Press Test connection to count the notes.` }
    }
    const config = settings.integrations[kind]
    const viaCli = kind === 'github' && settings.integrations.github.auth === 'gh'
    const hasSecret = secrets[kind] !== undefined
    const configured = hasSecret || viaCli
    const label = INTEGRATION_LABELS[kind]
    const secretWord = CREDENTIAL_WORD[kind]
    const known = tested[kind]
    return {
      kind,
      enabled: config.enabled,
      configured,
      hasSecret,
      ...(known && configured ? { account: known.account } : {}),
      detail: !config.enabled
        ? `${label} is off. Nothing is sent to it.`
        : !configured
          ? `${label} is on, but no ${secretWord} is stored yet.`
          : viaCli
            ? 'Uses the login of the GitHub CLI (`gh`). Nothing is stored here.'
            : known
              ? `Connected as ${known.account}.`
              : `${kind === 'typesafe' || kind === 'linear' ? 'An API key' : kind === 'slack' ? 'A webhook URL' : 'A token'} is stored. Use Test connection to check it.`,
      warnings: configured && known ? known.warnings : [],
      ...(config.enabled && !configured ? { fix: `Paste a ${label} ${secretWord}, then test the connection.` } : {})
    }
  }

  const requireIntegration = (kind: IntegrationKind): void => {
    const label = INTEGRATION_LABELS[kind]
    const status = integrationStatus(kind)
    if (!status.enabled) throw new Error(`${label} is turned off. Turn it on in Settings → Integrations.`)
    if (!status.configured) throw new Error(`No ${label} ${CREDENTIAL_WORD[kind]} is stored. Add one in Settings → Integrations.`)
    if ((kind === 'github' || kind === 'notion' || kind === 'linear') && sourceMode(kind) === 'error') {
      throw new Error(
        kind === 'github'
          ? 'GitHub rejected the token (HTTP 401: Bad credentials). Create a new token and paste it in Settings → Integrations.'
          : kind === 'linear'
            ? 'Linear rejected the API key (HTTP 401). Replace it in Settings → Integrations.'
          : 'Notion rejected the token (HTTP 401). The token may have been revoked, or the page is not shared with the integration.'
      )
    }
  }

  const originFor = (ref: WorkItemRef): WorkOrigin => {
    const { item } = seedFor(ref)
    return { ref: item.ref, title: item.title, url: item.url }
  }

  /** The exact text that would be sent, plus what a successful send would record. */
  const buildPublish = (request: PublishRequest): { preview: PublishPreview; path: string; url: string } => {
    const run = engine.get(request.runId)
    if (!run) throw new Error('Run not found.')
    // A follow-up becomes an issue from the stored run alone (ADR-0084), like the real service.
    if (request.target.kind === 'github-issue') {
      requireIntegration('github')
      const built = buildIssueDraft(run, request.target, `\n\n---\n_Sent from Forgeloop · run ${run.id}_`)
      if (!built.ok) throw new Error(built.message)
      const { title, body, path } = built.draft
      const destination = `${request.target.repo} · new issue`
      return {
        preview: { target: request.target, destination, title, body, bytes: new TextEncoder().encode(body).length, truncated: false, digest: digestOf(`${destination}\n${title}\n${body}`) },
        path,
        url: `https://github.com/${request.target.repo}/issues/${100 + Math.floor(Math.random() * 900)}`
      }
    }
    const step = request.path
      ? run.stepRuns.find((s) => s.path === request.path && s.status === 'succeeded')
      : [...run.stepRuns].reverse().find((s) => s.status === 'succeeded' && s.output.trim() !== '' && s.kind !== 'loop' && s.kind !== 'parallel')
    if (!step || step.output.trim() === '') throw new Error('This run has no finished step with output to send.')
    const target = request.target
    let destination: string
    let title: string | undefined
    let limit = 65_536
    let url: string
    if (target.kind === 'obsidian-append') {
      requireIntegration('obsidian')
      const ref = run.origin?.ref
      if (ref?.source !== 'obsidian') throw new Error('This run did not start from an Obsidian note, so there is no note to add to.')
      const vault = settings.integrations.obsidian.vaults.find((v) => v.id === ref.vaultId)
      if (!vault) throw new Error('That Obsidian vault is not in Settings → Integrations.')
      const draft = buildObsidianAppend({ factoryName: run.factoryName, runId: run.id, output: step.output, startedAt: run.startedAt })
      const destination = `Obsidian · ${vault.name} / ${ref.path} (end of the note)`
      return {
        preview: { target, destination, body: draft.text, bytes: new TextEncoder().encode(draft.text).length, truncated: draft.truncated, digest: digestOf(`${ref.path}\n${draft.text}`) },
        path: step.path,
        url: ''
      }
    }
    if (target.kind === 'obsidian-note') {
      requireIntegration('obsidian')
      const vaults = settings.integrations.obsidian.vaults
      const vault = vaults.find((v) => v.id === (target.vaultId ?? (vaults.length === 1 ? vaults[0]?.id : undefined)))
      if (!vault) throw new Error(target.vaultId ? 'That Obsidian vault is not in Settings → Integrations.' : 'Choose an Obsidian vault: this project has none, and Settings has several.')
      const folder = normalizeObsidianFolder(target.folder ?? vault.publishFolder ?? '')
      const problem = obsidianFolderProblem(folder)
      if (problem) throw new Error(problem)
      const draft = buildObsidianNote({
        factoryName: run.factoryName,
        subject: run.origin?.title ?? run.input,
        runId: run.id,
        output: step.output,
        startedAt: run.startedAt,
        ...(run.origin?.url ? { sourceUrl: run.origin.url } : {})
      })
      const resolved = { kind: 'obsidian-note' as const, vaultId: vault.id, folder }
      const destination = `Obsidian · ${vault.name} / ${folder === '' ? '' : `${folder}/`}${draft.fileName}.md`
      return {
        preview: { target: resolved, destination, title: draft.fileName, body: draft.text, bytes: new TextEncoder().encode(draft.text).length, truncated: draft.truncated, digest: digestOf(`${JSON.stringify(resolved)}\n${draft.fileName}\n${draft.text}`) },
        path: step.path,
        url: ''
      }
    }
    if (target.kind === 'github-pr-description') {
      requireIntegration('github')
      const current = `Adds a rate limiter to the public API.\n\nCloses #31.`
      const sha = '0123456789abcdef0123456789abcdef01234567'
      const body = `${current}\n\n<!-- forgeloop:begin sha=${sha} -->\n${step.output.trim()}\n<!-- forgeloop:end -->`
      return {
        preview: {
          target,
          destination: `${target.repo}#${target.number} · adds a Forgeloop section of the description`,
          title: `${target.repo}#${target.number} description`,
          body,
          bytes: new TextEncoder().encode(body).length,
          truncated: false,
          digest: digestOf(`${target.repo}#${target.number}\n${body}`)
        },
        path: step.path,
        url: `https://github.com/${target.repo}/pull/${target.number}`
      }
    }
    if (target.kind === 'github-comment') {
      requireIntegration('github')
      destination = `${target.repo}#${target.number}`
      url = `https://github.com/${target.repo}/issues/${target.number}#issuecomment-${Math.floor(Math.random() * 1e9)}`
    } else if (target.kind === 'linear-comment') {
      requireIntegration('linear')
      destination = `Linear · ${target.issue}`
      url = `https://linear.app/acme/issue/${target.issue}#comment-${Math.floor(Math.random() * 1e9)}`
    } else if (target.kind === 'slack-message') {
      requireIntegration('slack')
      limit = 3_500
      destination = 'Slack · the channel of the saved webhook'
      url = ''
    } else {
      requireIntegration('notion')
      limit = 200_000
      if (target.kind === 'notion-page') {
        const parent = target.parentPageId ?? settings.integrations.notion.parentPageId
        if (!parent) throw new Error('Choose a parent page in Settings → Integrations first.')
        title = `${run.factoryName} · ${run.origin?.title ?? run.input.split('\n')[0]?.slice(0, 60) ?? 'run'}`
        destination = 'Notion · new page'
      } else {
        destination = run.origin?.ref.source === 'notion' && run.origin.ref.pageId === (target as { pageId: string }).pageId ? `Notion · ${run.origin.title}` : 'Notion · existing page'
      }
      url = `https://www.notion.so/${newId('page').replace(/\W/g, '')}`
    }
    const full = `${step.output.trim()}\n\n— Sent from Forgeloop (run ${run.id})`
    const truncated = full.length > limit
    const body = truncated ? full.slice(0, limit) : full
    return {
      preview: {
        target,
        destination,
        ...(title ? { title } : {}),
        body,
        bytes: new TextEncoder().encode(body).length,
        truncated,
        digest: digestOf(`${destination}\n${title ?? ''}\n${body}`)
      },
      path: step.path,
      url
    }
  }

  /* Daily limits: the same pure functions core uses (`@shared/spend`), over the mock's own runs. */
  const fullRuns = (summaries: { id: string }[]): Run[] => summaries.map((r) => engine.get(r.id)).filter((r): r is Run => r !== null)
  const mockToday = (): SpendReport => spendReport({ runs: fullRuns(engine.summaries()), providers: [...providers.values()], settings })
  /** What the mock "Claude CLI" last reported: a 5-hour window part way through and a weekly limit, so dev:ui has something to show. */
  const mockQuota = (id: string, now: number): QuotaWindow[] => {
    if (id === 'claude-cli')
      return [
        { kind: 'five-hour', usedFraction: 0.62, resetsAt: new Date(now + 108 * 60_000).toISOString(), status: 'ok', source: 'provider' },
        { kind: 'weekly', usedFraction: 0.3, resetsAt: new Date(now + 3 * 86_400_000).toISOString(), status: 'ok', source: 'provider' }
      ]
    // A stand-in so dev:ui shows several providers at once (a warning and a used-up window). The real Codex CLI is not read yet.
    if (id === 'codex-cli')
      return [
        { kind: 'five-hour', usedFraction: 0.91, resetsAt: new Date(now + 25 * 60_000).toISOString(), status: 'warning', source: 'provider' },
        { kind: 'weekly', usedFraction: 0.55, resetsAt: new Date(now + 5 * 86_400_000).toISOString(), status: 'ok', source: 'provider' }
      ]
    return []
  }
  /**
   * `?allowance-demo=multi`: a handful of named providers in different states. Claude's figures are what the real CLI reported;
   * the rest are stand-ins (Codex, Gemini and the API providers are not read like that yet), so dev:ui can show a mixed setup.
   */
  const namedDemoAllowance = (now: number): ProviderAllowance[] => {
    const at = (minutes: number): string => new Date(now + minutes * 60_000).toISOString()
    const entry = (providerId: string, name: string, billing: 'metered' | 'subscription', windows: QuotaWindow[]): ProviderAllowance => {
      const tightest = windows.reduce<QuotaWindow | undefined>((a, w) => (!a || (w.status === 'blocked' && a.status !== 'blocked') || (w.usedFraction ?? 0) > (a.usedFraction ?? 0) ? w : a), undefined)
      return { providerId, name, billing, windows, ...(tightest ? { tightest } : {}), observedAt: now - 2 * 60_000 }
    }
    const win = (kind: QuotaWindow['kind'], usedFraction: number, minutes: number, source: QuotaWindow['source'] = 'provider'): QuotaWindow => ({
      kind,
      usedFraction,
      resetsAt: at(minutes),
      status: usedFraction >= 1 ? 'blocked' : usedFraction >= 0.8 ? 'warning' : 'ok',
      source
    })
    return [
      entry('demo-claude', 'Claude CLI', 'subscription', [win('five-hour', 0.21, 96), win('weekly', 0.13, 7_320)]),
      entry('demo-codex', 'Codex CLI', 'subscription', [win('five-hour', 0.91, 25), win('weekly', 0.55, 7_200)]),
      entry('demo-gemini', 'Gemini CLI', 'subscription', [win('daily', 1, 400, 'local')]),
      entry('demo-anthropic', 'Anthropic API', 'metered', [win('daily', 0.62, 400, 'local')]),
      entry('demo-openai', 'OpenAI', 'metered', [win('daily', 0.35, 400, 'local')]),
      entry('demo-local', 'Ollama (local)', 'metered', [win('daily', 0.04, 400, 'local')])
    ]
  }
  /** `?allowance-demo=1000` in dev:ui adds that many made-up providers, to see the dock and its list at scale. */
  const demoAllowance = (now: number): ProviderAllowance[] => {
    const demo = new URLSearchParams(window.location.search).get('allowance-demo')
    if (demo === 'multi') return namedDemoAllowance(now)
    const count = Math.min(5000, Number(demo) || 0)
    return Array.from({ length: count }, (_, i) => {
      const usedFraction = ((i * 37) % 101) / 100
      const window: QuotaWindow = {
        kind: i % 3 === 0 ? 'weekly' : 'five-hour',
        usedFraction,
        resetsAt: new Date(now + (((i * 13) % 280) + 5) * 60_000).toISOString(),
        status: usedFraction >= 1 ? 'blocked' : usedFraction >= 0.8 ? 'warning' : 'ok',
        source: 'provider'
      }
      return { providerId: `demo-${i}`, name: `Provider ${i + 1}`, billing: 'subscription' as const, windows: [window], tightest: window, observedAt: now - 60_000 }
    })
  }
  const mockAllowance = (): ProviderAllowance[] => {
    const now = Date.now()
    const report = mockToday()
    const real = [...providers.values()]
      .filter((p) => p.enabled && p.added !== false)
      .map((p) => mergeAllowance(p, mockQuota(p.id, now).length ? { windows: mockQuota(p.id, now), observedAt: now - 5 * 60_000 } : undefined, report.providers.find((line) => line.providerId === p.id), now))
      .filter((a) => a.windows.length > 0 || a.billing !== undefined)
    return new URLSearchParams(window.location.search).get('allowance-demo') === 'multi' ? demoAllowance(now) : [...demoAllowance(now), ...real]
  }
  const mockProviderIds = (factory: Factory, override: ModelChoice, providerTierModels: ProviderTierModels | undefined): string[] => {
    const all = [...providers.values()]
    const planned = plannedProviders({ factory, override, providerTierModels, levels: modelLevels(settings.modelLevels), defaultProviderId: settings.defaultProviderId, providers: all })
    // `auto`: the mock's "first ready provider" is the first enabled one, as in the mock engine.
    const first = planned.auto ? all.find((p) => p.enabled)?.id : undefined
    return first ? [...new Set([...planned.providerIds, first])] : planned.providerIds
  }
  const assertDailyLimits = (factory: Factory, override: ModelChoice, providerTierModels: ProviderTierModels | undefined): void => {
    const { blocking } = checkDailyLimits(mockToday(), { providerIds: mockProviderIds(factory, override, providerTierModels) })
    if (blocking.length > 0) throw new Error(blocking.map((b) => b.message).join(' '))
  }
  const mockForecast = (factoryId: string, override: ModelChoice): SpendForecast => {
    const factory = withPresetModels(requireFactory(factoryId), settings.savedPresets, settings.builtInPresetModels)
    const mine = engine
      .summaries()
      .filter((r) => r.factoryId === factoryId && (r.status === 'succeeded' || r.status === 'failed' || r.status === 'cancelled') && r.usage.inputTokens + r.usage.outputTokens > 0)
    const succeeded = mine.filter((r) => r.status === 'succeeded')
    const estimate = estimateNextRun(fullRuns((succeeded.length > 0 ? succeeded : mine).slice(0, ESTIMATE_SAMPLE)), [...providers.values()])
    const report = mockToday()
    const providerIds = mockProviderIds(factory, override, settings.providerTierModels)
    return { report, estimate, providerIds, check: checkDailyLimits(report, { providerIds, estimate }) }
  }

  const ciApi = (): typeof ci => ci
  const ci = createMockCi({
    requireWatching: () => {
      requireIntegration('github')
      if (!settings.integrations.github.ci?.watch) throw new Error('Following pull request checks is switched off. Turn it on in Settings → Integrations → GitHub.')
    },
    startFix: (ref, report, chosen) => {
      // The watch's own choice wins; the old app-wide choice stays readable as a last fallback (ADR-0039).
      const factoryId = chosen ?? settings.integrations.github.ci?.factoryId
      const picked = (factoryId ? factories.get(factoryId) : undefined) ?? [...factories.values()].find((f) => f.templateId === 'ci-fix')
      const factory = picked ? effective(picked) : undefined
      if (!factory) throw new Error('Choose the workflow that fixes failing checks (Settings → Integrations → GitHub) before using automatic fixing.')
      const origin = originFor({ source: 'github', repo: ref.repo, number: ref.number, kind: 'pr' })
      return engine.start({ factoryId: factory.id, input: report, origin: origin.ref, requestId: `ci-fix:${ref.repo.toLowerCase()}#${ref.number}:${Date.now().toString(16)}` }, 'ci').then((r) => r.runId)
    }
  })

  const selfUpdate = createMockUpdates(
    mockUpdateScenario(window.location.search),
    () => engine.summaries().filter((r) => r.status === 'running' || r.status === 'awaiting-approval').length
  )

  const api: FactoryApi = {
    app: {
      info: () => latency({ version: '0.1.0 (mock)', platform: 'linux', secretBackend: secretBackend(), dataDir: '/home/dev/.config/Forgeloop' }),
      doctor: () => latency(doctor(), 450),
      // The browser preview has no second app (`?sibling=missing`, `?sibling=fails`).
      ...previewSibling('Forgeloop Autopilot', siblingSearch),
      async resetAll() {
        // The real app wipes its data folder and restarts; the browser preview does the same by reloading its in-memory state.
        await latency(undefined, 600)
        window.location.reload()
      }
    },

    appRun: {
      status: () => latency(mockAppRun.list()),
      suggest: (projectId) => (projects.has(projectId) ? latency(mockAppRun.suggest()) : Promise.reject(new Error('Project not found.'))),
      start: async (projectId) => {
        const project = projects.get(projectId)
        if (!project) throw new Error('Project not found.')
        return mockAppRun.start(project)
      },
      stop: async (projectId) => mockAppRun.stop(projectId),
      open: async (projectId) => {
        if (!mockAppRun.list().some((s) => s.projectId === projectId && s.platform === 'web' && s.state === 'ready')) throw new Error('The web app is not running.')
      },
      output: async (projectId) => (mockAppRun.list().some((s) => s.projectId === projectId) ? '# web\n\n  VITE ready in 312 ms\n  ➜  Local:   http://localhost:5173/\n' : '')
    },

    devices: {
      list: () =>
        latency<DeviceInfo[]>([
          { kind: 'browser', id: 'browser:chromium', label: 'Chromium', state: 'ready', available: true },
          { kind: 'browser', id: 'browser:firefox', label: 'Firefox', state: 'ready', available: true, note: 'Not in the Playwright browser folder. The project\'s own runner may bring its own.' },
          { kind: 'browser', id: 'browser:webkit', label: 'WebKit', state: 'ready', available: true },
          { kind: 'android', id: 'android:Pixel_8_API_35', label: 'Pixel_8_API_35', name: 'Pixel_8_API_35', state: 'stopped', available: true },
          { kind: 'android', id: 'android:Pixel_Tablet_API_34', label: 'Pixel_Tablet_API_34', name: 'Pixel_Tablet_API_34', state: 'running', available: true },
          { kind: 'ios', id: 'ios:2F7B1C0E-6D1A-4C55-9A57-0D2A7A6E1001', label: 'iPhone 16 (iOS 18.2)', name: 'iPhone 16', runtime: 'iOS-18-2', state: 'stopped', available: true },
          { kind: 'ios', id: 'ios:2F7B1C0E-6D1A-4C55-9A57-0D2A7A6E1002', label: 'iPhone SE (3rd generation) (iOS 17.5)', name: 'iPhone SE (3rd generation)', runtime: 'iOS-17-5', state: 'running', available: true }
        ])
    },

    factories: {
      list: () => latency([...factories.values()].map((f) => clone(effective(f)))),
      get: (id) => latency(factories.has(id) ? clone(requireFactory(id)) : null),
      save: (factory) => {
        if (!factory.name.trim()) return Promise.reject(new Error('A factory needs a name.'))
        const existing = factories.get(factory.id)
        const name = factory.name.trim()
        if (name !== existing?.name && isFactoryNameTaken(name, [...factories.values()], factory.projectId, factory.id)) {
          return Promise.reject(new Error(`A factory named "${name}" already exists in this project.`))
        }
        try {
          const before = existing ? clone(existing) : undefined
          const saved = store({ ...factory, name, ...(factory.autonomy ? { autonomy: assistedPolicy(factory.autonomy) } : {}) })
          const after = factories.get(saved.id)
          if (before && after && travelingFingerprint(before) !== travelingFingerprint(after)) {
            factoryVersions.set(before.id, [...(factoryVersions.get(before.id) ?? []), before].slice(-MAX_FACTORY_VERSIONS))
          }
          return latency(saved, 120)
        } catch (error) {
          return Promise.reject(error)
        }
      },
      versions: (id) => {
        if (!factories.has(id)) return Promise.reject(new Error('Factory not found'))
        return latency([...(factoryVersions.get(id) ?? [])].map(versionOf).sort((a, b) => b.savedAt - a.savedAt))
      },
      restoreVersion: (id, versionId) => {
        const current = factories.get(id)
        if (!current) return Promise.reject(new Error('Factory not found'))
        const snapshot = (factoryVersions.get(id) ?? []).find((f) => String(f.updatedAt) === versionId)
        if (!snapshot) return Promise.reject(new Error('That version is no longer there.'))
        return latency(store(restoreFromVersion(snapshot, current, Date.now())), 120)
      },
      delete: (id, options) => {
        requireFactory(id)
        const mine = engine.summaries().filter((r) => r.factoryId === id)
        if (mine.some((r) => engine.isActive(r.id))) return Promise.reject(new Error('Cancel the running runs of this factory first.'))
        removeRuns(mine.map((r) => r.id), options?.runs ?? 'archive')
        factories.delete(id)
        return latency(undefined)
      },
      archive: (id, archived) => {
        const source = factories.get(id)
        if (!source) return Promise.reject(new Error('Factory not found'))
        const next: Factory = { ...source, updatedAt: Date.now() }
        if (archived) next.archivedAt = Date.now()
        else delete next.archivedAt
        factories.set(id, next)
        return latency(clone(effective(next)))
      },
      duplicate: (id, projectId) => {
        const source = factories.get(id)
        if (!source) return Promise.reject(new Error('Factory not found'))
        const target = projectId ?? source.projectId
        if (!target || !projects.has(target)) return Promise.reject(new Error('Choose a project for this factory.'))
        const now = Date.now()
        const copy: Factory = { ...clone(source), id: newId('factory'), name: freeName(`${source.name} (copy)`, target), steps: reidentify(source.steps), pinned: false, projectId: target, createdAt: now, updatedAt: now }
        delete copy.archivedAt
        return latency(store(copy))
      },
      templateUpdate: async (id) => latency(templateUpdateFor(requireFactory(id), galleryTemplates()) ?? null),
      applyTemplateUpdate: async (id, version) => {
        const factory = requireFactory(id)
        const template = templateFor(factory.templateId, galleryTemplates())
        if (!template) throw new AppError('The template of this factory is no longer there.', 'not-found')
        if ((template.version ?? 1) !== version) throw new AppError('The template changed again since you looked. Look at what changed once more.', 'invalid')
        if ((template.version ?? 1) <= (factory.templateVersion ?? 1)) throw new AppError('This factory already has that version of its template.', 'invalid')
        return latency(store(applyTemplateUpdate(factory, template, new Set(providers.keys()))))
      },
      createFromTemplate: (templateId, name, projectId) => {
        const replacement = [...customTemplates.values()].find((t) => t.replaces === templateId)
        const template = replacement ?? MOCK_TEMPLATES.find((t) => t.id === templateId) ?? customTemplates.get(templateId)
        if (!template) return Promise.reject(new Error('Template not found'))
        if (!projectId || !projects.has(projectId)) return Promise.reject(new Error('Choose a project for this factory.'))
        const now = Date.now()
        // The project decides the files and where a run works, so the app-wide defaults for those do not apply in it.
        const all = settings.factoryDefaults
        const defaults = all ? { ...all, context: undefined, workspace: undefined } : all
        const made = applyFactoryDefaults({
          projectId,
          id: newId('factory'),
          name: freeName(name ?? template.name, projectId),
          description: template.description,
          templateId: template.id,
          templateVersion: template.version ?? 1,
          context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true, ...template.context },
          inputHint: template.inputHint,
          steps: reidentify(template.steps),
          ...(template.skills ? { skills: [...template.skills] } : {}),
          ...(template.modelStrategy ? { modelStrategy: template.modelStrategy } : {}),
          ...(template.modelPreset ? { modelPreset: template.modelPreset } : {}),
          ...(template.tierModels ? { tierModels: clone(template.tierModels) } : {}),
          ...(template.roles?.length ? { roles: clone(template.roles) } : {}),
          createdAt: now,
          updatedAt: now,
          pinned: false
        }, defaults, settings.savedPresets)
        return latency(store(made))
      },
      exportToFile: async (id) => {
        const factory = requireFactory(id)
        downloadText(`${factory.name.replace(/\W+/g, '-').toLowerCase()}.workflow.json`, await api.factories.exportToText(id))
        return `~/Downloads/${factory.name.replace(/\W+/g, '-').toLowerCase()}.workflow.json`
      },
      importFromFile: async (projectId) => {
        const text = await pickTextFile()
        return text === null ? null : importFactory(text, projectId)
      },
      importFromText: (json, projectId) => {
        try {
          return latency(importFactory(json, projectId))
        } catch (error) {
          return Promise.reject(error)
        }
      },
      exportToText: (id) => {
        // As in core: the factory with its preset's models, and without the levels that live on this machine only (ADR-0060).
        const { context, commandAccess: _access, unattendedCommandAccess: _unattended, ...rest } = withPresetModels(requireFactory(id), settings.savedPresets, settings.builtInPresetModels)
        const { projectPath: _omitted, ...safeContext } = context
        return latency(
          JSON.stringify(
            { format: WORKFLOW_FORMAT, schemaVersion: SCHEMA_VERSION, exportedAt: Date.now(), factory: { ...rest, steps: stripLocalLevels(rest.steps), tierModels: stripLocalLevelRows(rest.tierModels), context: safeContext } },
            null,
            2
          )
        )
      },
      suggestCommands: (id) => {
        requireFactory(id)
        return latency(['pnpm test', 'pnpm run typecheck', 'pnpm run lint', 'pnpm exec vitest', 'git status', 'git diff', 'git log', 'ls', 'cat', 'grep'], 150)
      },
      exportToProject: (id) => {
        const factory = requireFactory(id)
        if (!factory.context.projectPath) return Promise.reject(new Error('This factory has no project folder yet. Choose a project for it first.'))
        // A new save is a folder with its prompts as Markdown files (ADR-0143); the mock keeps the joined text under the folder's flow.json.
        const file = `${MOCK_FLOW_DIR}/${factory.name.replace(/\W+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'factory'}/flow.json`
        const created = !projectFlows.has(file)
        return api.factories.exportToText(id).then((json) => {
          projectFlows.set(file, json)
          return { file, created }
        })
      },
      listProjectFlows: () => {
        const release = `${MOCK_FLOW_DIR}/release-checklist.flow.json`
        const rows = [
          { file: BROKEN_FLOW.file, error: BROKEN_FLOW.error },
          { file: release, name: 'Release checklist' },
          ...[...projectFlows.entries()].map(([file, json]) => {
            const parsed = FactoryExportSchema.safeParse(JSON.parse(json))
            return parsed.success ? { file, name: parsed.data.factory.name } : { file, error: parsed.error.issues[0]?.message ?? 'Invalid workflow' }
          })
        ]
        return latency(rows.filter((r, i) => rows.findIndex((o) => o.file === r.file) === i).sort((a, b) => a.file.localeCompare(b.file)), 220)
      },
      importFromProject: (projectPath, file) => {
        const project = [...projects.values()].find((p) => p.path === projectPath)
        if (!project) return Promise.reject(new Error('Choose a project for this factory.'))
        if (file === BROKEN_FLOW.file) return Promise.reject(new Error(`${file}: ${BROKEN_FLOW.error}`))
        const saved = projectFlows.get(file)
        if (saved) return latency(importFactory(saved, project.id), 200)
        if (file !== `${MOCK_FLOW_DIR}/release-checklist.flow.json`) return Promise.reject(new Error(`${file} was not found in the project folder.`))
        const now = Date.now()
        const factory = FactorySchema.parse({
          id: 'from-project',
          name: 'Release checklist',
          description: 'Committed with the project in .factory/flows.',
          steps: [{ id: 'checklist', title: 'Build the checklist', kind: 'custom', prompt: 'Turn these changes into a release checklist.\n\n{{input}}' }],
          createdAt: now,
          updatedAt: now
        })
        return latency(importFactory(JSON.stringify({ format: WORKFLOW_FORMAT, schemaVersion: SCHEMA_VERSION, exportedAt: now, factory }), project.id), 200)
      }
    },

    projects: {
      list: () => latency([...projects.values()].map(clone).sort((a, b) => a.name.localeCompare(b.name))),
      get: (id) => latency(projects.has(id) ? clone(projects.get(id) as Project) : null),
      save: (project) => {
        if (!project.name.trim()) return Promise.reject(new Error('A project needs a name.'))
        if (!project.path.startsWith('/')) return Promise.reject(new Error('A project needs the full path of its folder.'))
        const existing = projects.get(project.id)
        if (project.obsidianVaultId !== undefined && project.obsidianVaultId !== existing?.obsidianVaultId && !settings.integrations.obsidian.vaults.some((v) => v.id === project.obsidianVaultId)) {
          return Promise.reject(new Error('That Obsidian vault is not in Settings → Integrations.'))
        }
        const saved: Project = { ...clone(project), createdAt: existing?.createdAt ?? project.createdAt, updatedAt: Date.now() }
        projects.set(saved.id, saved)
        if (saved.path !== existing?.path) settings = { ...settings, recentProjects: touchRecentProject(settings.recentProjects, saved.path, Date.now()) }
        return latency(clone(saved))
      },
      delete: (id, options) => {
        const inside = [...factories.values()].filter((f) => f.projectId === id)
        const mine = engine.summaries().filter((r) => r.projectId === id || inside.some((f) => f.id === r.factoryId))
        if (mine.some((r) => engine.isActive(r.id))) return Promise.reject(new Error('Cancel the running runs of this project first.'))
        removeRuns(mine.map((r) => r.id), options?.runs ?? 'archive')
        for (const f of inside) factories.delete(f.id)
        projects.delete(id)
        return latency(undefined)
      },
      archive: (id, archived) => {
        const project = projects.get(id)
        if (!project) return Promise.reject(new Error('Project not found.'))
        for (const [fid, f] of factories) {
          if (f.projectId !== id) continue
          const next: Factory = { ...f, updatedAt: Date.now() }
          if (archived) next.archivedAt = Date.now()
          else delete next.archivedAt
          factories.set(fid, next)
        }
        const next: Project = { ...project, updatedAt: Date.now() }
        if (archived) next.archivedAt = Date.now()
        else delete next.archivedAt
        projects.set(id, next)
        return latency(clone(next))
      },
      createFromFolder: (path, name) => {
        if (!path.startsWith('/')) return Promise.reject(new Error('A project needs the full path of its folder.'))
        const existing = [...projects.values()].find((p) => p.path === path)
        if (existing) return latency(clone(existing))
        const now = Date.now()
        const created: Project = { id: newId('project'), name: name?.trim() || path.split('/').filter(Boolean).pop() || path, path, context: { include: [], exclude: [...STANDARD_EXCLUDE], maxBytes: 60_000, includeTree: true }, templateIds: [], createdAt: now, updatedAt: now }
        projects.set(created.id, created)
        settings = { ...settings, recentProjects: touchRecentProject(settings.recentProjects, path, now) }
        return latency(clone(created))
      },
      factoriesUsing: (id) => latency([...factories.values()].filter((f) => f.projectId === id).map((f) => clone(effective(f))))
    },

    templates: {
      list: () => latency(clone(galleryTemplates())),
      saveFromFactory: (factoryId, details) => {
        const source = withPresetModels(requireFactory(factoryId), settings.savedPresets, settings.builtInPresetModels)
        const { projectPath: _projectPath, ...context } = source.context
        const template: FactoryTemplate = {
          id: newId('tpl'),
          name: details?.name?.trim() || source.name,
          description: details?.description ?? source.description,
          category: details?.category ?? 'build',
          custom: true,
          outline: source.steps.filter((s) => !s.disabled).map((s) => s.title),
          inputHint: source.inputHint,
          steps: stripLocalLevels(clone(source.steps)),
          ...(source.roles?.length ? { roles: stripLocalLevels(clone(source.roles)) } : {}),
          context
        }
        customTemplates.set(template.id, template)
        return latency(clone(template))
      },
      update: (id, patch) => {
        const existing = customTemplates.get(id)
        if (!existing) return Promise.reject(new Error('Template not found. Only templates you saved can be edited.'))
        if (patch.name !== undefined && !patch.name.trim()) return Promise.reject(new Error('A template needs a name.'))
        const next = { ...existing, ...(patch.name !== undefined ? { name: patch.name.trim() } : {}), ...(patch.description !== undefined ? { description: patch.description } : {}), ...(patch.category ? { category: patch.category } : {}) }
        customTemplates.set(id, next)
        return latency(clone(next))
      },
      delete: (id) => {
        customTemplates.delete(id)
        return latency(undefined)
      },
      saveFromShape: (shape, target, details) => {
        const { projectPath: _projectPath, ...context } = shape.context
        const make = (id: string, extra: Partial<FactoryTemplate> = {}): FactoryTemplate => ({
          id,
          name: details?.name?.trim() || shape.name,
          description: details?.description ?? shape.description,
          category: details?.category ?? 'build',
          custom: true,
          outline: shape.steps.filter((s) => !s.disabled).map((s) => s.title),
          inputHint: shape.inputHint,
          steps: clone(shape.steps),
          context,
          ...(shape.skills ? { skills: [...shape.skills] } : {}),
          ...(shape.modelStrategy ? { modelStrategy: shape.modelStrategy } : {}),
          ...(shape.modelPreset ? { modelPreset: shape.modelPreset } : {}),
          ...(shape.tierModels ? { tierModels: clone(shape.tierModels) } : {}),
          ...(shape.roles?.length ? { roles: clone(shape.roles) } : {}),
          ...extra
        })
        let saved: FactoryTemplate
        if (target.mode === 'copy') saved = make(newId('tpl'))
        else if (customTemplates.has(target.id)) {
          const existing = customTemplates.get(target.id)
          saved = make(target.id, { version: (existing?.version ?? 1) + 1, ...(existing?.replaces ? { replaces: existing.replaces } : {}) })
        } else if (MOCK_TEMPLATES.some((t) => t.id === target.id)) {
          const earlier = [...customTemplates.values()].find((t) => t.replaces === target.id)
          saved = make(earlier?.id ?? newId('tpl'), { replaces: target.id, version: (earlier?.version ?? 1) + 1 })
        } else return Promise.reject(new Error('Template not found.'))
        customTemplates.set(saved.id, saved)
        return latency(clone(saved))
      },
      restoreShipped: (shippedId) => {
        for (const [id, t] of customTemplates) if (t.replaces === shippedId) customTemplates.delete(id)
        return latency(undefined)
      }
    },

    autonomy: {
      paused: async () => mockPaused,
      setPaused: async (paused) => {
        mockPaused = paused
      }
    },
    providers: {
      list: () => latency([...providers.values()].map(clone)),
      save: (provider) => {
        const parsed = ProviderConfigSchema.safeParse(provider)
        if (!parsed.success) return Promise.reject(new Error(parsed.error.issues[0]?.message ?? 'Invalid provider'))
        const existing = providers.get(parsed.data.id)
        const view: ProviderView = { ...parsed.data, hasSecret: existing?.hasSecret ?? false }
        providers.set(view.id, view)
        return latency(clone(view))
      },
      delete: (id) => {
        if (viewProvider(id).builtin) return Promise.reject(new Error('Built-in providers cannot be deleted.'))
        providers.delete(id)
        return latency(undefined)
      },
      setSecret: (id, secret) => {
        if (!secret.trim()) return Promise.reject(new Error('The key is empty.'))
        if (secretBackend() === 'unavailable') return Promise.reject(new Error('Secure storage is unavailable on this machine.'))
        const view = { ...viewProvider(id), hasSecret: true }
        providers.set(id, view)
        return latency(clone(view), 200)
      },
      clearSecret: (id) => {
        const view = { ...viewProvider(id), hasSecret: false }
        providers.set(id, view)
        return latency(clone(view))
      },
      test: (id, model) => {
        const provider = viewProvider(id)
        if (isCommandProvider(provider)) {
          if (!provider.command?.trim()) return latency({ ok: false, message: 'No command is configured.' })
          return latency({ ok: true, message: `Found \`${provider.command}\` and it answered.`, sample: 'OK', latencyMs: 412 }, 800)
        }
        if (provider.requiresKey && !provider.hasSecret) {
          return latency({ ok: false, message: `No API key is stored for ${provider.name}. Add one above and try again.` }, 500)
        }
        return latency({ ok: true, message: `Reached ${provider.baseUrl ?? 'the API'} with ${model || provider.defaultModel || 'the default model'}.`, sample: 'Pong.', latencyMs: 640 }, 900)
      },
      listModels: (id) => {
        const provider = viewProvider(id)
        const stored = [...provider.models]
        if (isCommandProvider(provider)) return latency({ ok: true, models: stored, source: 'stored' as const })
        if (provider.requiresKey && !provider.hasSecret) {
          return latency({ ok: false, models: stored, source: 'stored' as const, message: 'Add an API key to detect models.' })
        }
        // Stands in for a local server: what a machine with Ollama would report.
        const found = provider.id === 'ollama' ? ['llama3.2:3b', 'qwen2.5-coder:7b', 'mistral:latest'] : stored
        return latency({ ok: true, models: found, source: 'remote' as const }, 400)
      }
    },

    runs: {
      // The app's own run manager does the checks (empty task, request id, daily limits, follow-ups); only the pretend providers are the mock's.
      start: async (options) => latency(await engine.start(options), 150),
      dismissFollowUp: async (runId, followUpId) => latency(await engine.dismissFollowUp(runId, followUpId), 50),
      cancel: (runId) => {
        engine.cancel(runId)
        return latency(undefined)
      },
      resolveApproval: (runId, path, decision) => {
        // A refused answer is a rejected promise, as over the bridge, not a throw.
        try {
          engine.resolveApproval(runId, path, decision)
        } catch (error) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)))
        }
        return latency(undefined, 50)
      },
      list: async (filter = {}) => {
        await seeding
        const needle = filter.query?.trim().toLowerCase()
        const archived = filter.archived ?? 'hide'
        const rows = engine
          .summaries()
          .filter((r) => archived === 'include' || (archived === 'only') === !!r.archivedAt)
          .filter((r) => !filter.projectId || r.projectId === filter.projectId)
          .filter((r) => !filter.factoryId || r.factoryId === filter.factoryId)
          .filter((r) => !filter.status || r.status === filter.status)
          .filter((r) => !filter.openFollowUps || (r.openFollowUps ?? 0) > 0)
          .filter((r) => !needle || `${r.input} ${r.factoryName}`.toLowerCase().includes(needle))
        return latency(rows.slice(0, filter.limit ?? 100))
      },
      get: async (runId) => (await seeding, latency(engine.get(runId), 60)),
      events: async (runId) => (await seeding, latency(engine.events(runId), 60)),
      delete: (runId) => {
        engine.delete(runId)
        return latency(undefined)
      },
      archive: (runIds, archived) => latency(bulkRuns(runIds, (id) => engine.setArchived(id, archived ? Date.now() : undefined))),
      deleteMany: (runIds) => latency(bulkRuns(runIds, (id) => (engine.delete(id), true))),
      active: async () => (await seeding, latency(engine.summaries().filter((r) => r.status === 'running' || r.status === 'awaiting-approval'))),
      rerun: async (runId) => latency(await engine.rerun(runId), 150),
      compare: async (runId, options) => latency(await engine.compare(runId, options), 150),
      resume: async (runId) => latency(await engine.resume(runId), 150),
      search: async (query, limit) => latency(await engine.search(query, limit), 280),
      exportToFile: (runId) => {
        const run = engine.get(runId)
        if (!run) return Promise.reject(new Error('Run not found'))
        downloadText(`run-${runId}.audit.json`, JSON.stringify({ run, events: engine.events(runId) }, null, 2))
        return latency(`~/Downloads/run-${runId}.audit.json`)
      },
      screenshot: (_runId, name) => latency(MOCK_SCREENSHOT(name), 120),
      artifacts: (runId, path) => latency(engine.artifacts(runId, path, (file) => appliedFiles.has(file) || treeFiles().includes(file)), 120),
      applyArtifact: (runId, artifact) => {
        const run = engine.get(runId)
        if (!run?.factory.context.projectPath) return Promise.reject(new Error('This factory has no project folder, so there is nowhere to write the file.'))
        if (artifact.file.startsWith('/') || artifact.file.split('/').includes('..')) {
          return Promise.reject(new Error(`Refusing to write "${artifact.file}": it is outside the project folder.`))
        }
        if (artifact.incomplete) return Promise.reject(new Error('That file looks cut short (its block never closed), so it is not applied. Run the step again to get the whole file.'))
        const created = !(appliedFiles.has(artifact.file) || treeFiles().includes(artifact.file))
        appliedFiles.add(artifact.file)
        fileContents.set(artifact.file, artifact.content)
        const known = git.changes.find((c) => c.path === artifact.file)
        if (known) known.code = created ? '??' : ' M'
        else git.changes.push({ path: artifact.file, code: created ? '??' : ' M' })
        void engine.recordApplied(runId, artifact.file, artifact.content.length)
        return latency({ file: artifact.file, created }, 250)
      }
    },

    planner: {
      refinePrompt: ({ text, action }) => {
        const first = text.trim().split('\n')[0]?.slice(0, 80) ?? ''
        const answer =
          action === 'tighten'
            ? text.trim().replace(/\s+/g, ' ')
            : action === 'acceptance'
              ? `- The result does what this asks: ${first}\n- Nothing outside the described scope changes\n- It can be checked without guessing`
              : action === 'checklist'
                ? `- [ ] Read the relevant files\n- [ ] ${first}\n- [ ] Check the result`
                : 'Each {{variable}} stands for text filled in when the step runs. It is empty when its source has nothing.'
        return latency({ text: answer }, 400)
      },
      breakdown: ({ goal }) => {
        const topic = goal.trim().split('\n')[0]?.slice(0, 60) ?? 'the goal'
        const steps: Step[] = [
          { id: newId('step'), title: 'Plan the approach', kind: 'plan', prompt: `Plan how to achieve: ${topic}\n\n{{input}}\n\n{{files}}`, system: '', gate: 'none', remember: false, disabled: false, tier: 'strong', tierReason: 'Later steps follow this plan, so it needs the deepest reasoning.' },
          { id: newId('step'), title: 'Implement', kind: 'generate', prompt: 'Implement the plan.\n\n{{previous}}', system: '', gate: 'after', remember: false, disabled: false, tier: 'balanced', tierReason: 'Follows the detailed plan from the previous step.' },
          {
            id: newId('step'),
            title: 'Review and refine',
            kind: 'loop',
            prompt: '',
            system: '',
            gate: 'none',
            remember: false,
            disabled: false,
            maxIterations: 3,
            stopWhen: 'LGTM',
            steps: [
              { id: newId('step'), title: 'Review', kind: 'review', prompt: 'Review for bugs. Reply LGTM when clean.\n\n{{previous}}', system: '', gate: 'none', remember: false, disabled: false, tier: 'strong', tierReason: 'Has to catch subtle bugs the implementation missed.' },
              { id: newId('step'), title: 'Refine', kind: 'refine', prompt: 'Apply the feedback.\n\n{{previous}}', system: '', gate: 'none', remember: false, disabled: false, tier: 'balanced', tierReason: 'Applies concrete review feedback.' }
            ]
          },
          { id: newId('step'), title: 'Write tests', kind: 'test', prompt: 'Write tests for the change.\n\n{{steps.generate.output}}', system: '', gate: 'none', remember: false, disabled: false, tier: 'balanced', tierReason: 'Tests for code that is already written.' }
        ]
        return latency(steps, 1100)
      },
      proposeSetup: async ({ task }) => {
        // A stand-in for the model: the steps of the breakdown, a title from the first line, and a skill whose name appears in the task.
        const first = task.trim().split('\n')[0] ?? ''
        const steps = await api.planner.breakdown({ goal: task })
        const listing = await api.skills.list({})
        const words = task.toLowerCase()
        const skills = listing.skills.filter((s) => words.includes(s.name.toLowerCase().split(/[-_ ]/)[0] ?? '')).map((s) => s.name).slice(0, 2)
        // Every field the planner can propose, so the dialog shows them all: skills per step, questions on the plan, a condition on an earlier
        // step, and one step without a tier (the dialog fills it from the factory's preset).
        const impl = steps.find((s) => s.kind === 'generate')
        const detailed = steps.map((s, i) => {
          const { tier: _tier, tierReason: _reason, ...untiered } = s
          return {
            ...(i === steps.length - 1 ? untiered : s),
            ...(skills.length > 0 && s.kind !== 'document' && s.kind !== 'loop' ? { skills: [skills[0]!] } : {}),
            ...(s.kind === 'plan' ? { askQuestions: true } : {}),
            ...(s.kind === 'generate' ? { reportFollowUps: true } : {}),
            ...(s.kind === 'test' && impl ? { when: { source: impl.id, op: 'not-contains' as const, value: 'no changes' } } : {})
          }
        })
        return {
          name: first.length > 0 ? first.slice(0, 60) : undefined,
          description: first.length > 0 ? `Works on: ${first.slice(0, 120)}` : undefined,
          modelStrategy: task.trim().length > 120 ? 'by-kind' : 'single',
          steps: detailed,
          skills
        }
      },
      editSteps: async ({ instruction, steps, target }) => {
        // A stand-in for the model that follows the same rules as the real one: an instruction and a place that exists are required.
        const text = instruction.trim()
        const outOfRange = target.kind === 'insert' ? target.after !== null && (target.after < 0 || target.after >= steps.length) : target.index < 0 || target.index >= steps.length
        if (!text || text.length > 4000 || outOfRange) throw new Error('Say what you want changed, in text of a reasonable length, and pick a place that exists in the flow.')
        const base = { system: '', gate: 'none' as const, remember: false, disabled: false, tier: 'balanced' as const, tierReason: 'Fits the steps around it.' }
        if (target.kind === 'change') {
          const old = steps[target.index]!
          return latency({ steps: [{ ...base, id: newId('step'), title: old.title, kind: old.kind, prompt: `${old.prompt}\n\nAlso: ${text}` } as Step] }, 900)
        }
        const kind = /test/i.test(text) ? 'test' : /review|check|audit/i.test(text) ? 'review' : 'custom'
        let title = text.split(/\s+/).slice(0, 5).join(' ')
        while (title && '.,;:'.includes(title.slice(-1))) title = title.slice(0, -1)
        return latency({ steps: [{ ...base, id: newId('step'), title: title.charAt(0).toUpperCase() + title.slice(1), kind, prompt: `${text}\n\nWork from the previous step's result:\n{{previous}}` } as Step] }, 900)
      },
      suggestTiers: ({ steps }) => {
        // A stand-in for the model: the kind's usual tier, made cheaper for mechanical prompts and after a strong plan.
        const modelKinds = new Set<string>(['plan', 'generate', 'review', 'refine', 'test', 'document', 'custom'])
        let afterPlan = false
        const out = steps.filter((s) => modelKinds.has(s.kind)).map((s) => {
          const mechanical = /\b(rename|format|changelog|summar|commit message)/i.test(`${s.title} ${s.prompt}`)
          const rate = (): [ModelTier, string] => {
            if (mechanical) return ['fast', 'Mechanical work a fast model handles well.']
            if (s.kind === 'plan') return ['strong', 'Later steps follow this plan, so it needs the deepest reasoning.']
            if (s.kind === 'review') return ['strong', 'Has to catch subtle bugs.']
            if (s.kind === 'document') return ['fast', 'Writing docs from finished work.']
            if (s.kind === 'generate' && afterPlan) return ['balanced', 'Follows the plan made by the earlier step.']
            if (s.kind === 'generate') return ['strong', 'Writes the code without a plan to follow.']
            return ['balanced', 'Carries out clear instructions.']
          }
          const [tier, why] = rate()
          if (s.kind === 'plan') afterPlan = true
          return { id: s.id, tier, why }
        })
        return latency(out, 900)
      }
    },

    scores: {
      list: (filter) => scoring.list(filter ?? {})
    },

    failures: {
      diagnose: (id) => failureManager.diagnose(id),
      applyFix: (id, instructions) => failureManager.applyFix(id, instructions),
      list: (filter) => failures.list(filter),
      patterns: (filter) => failures.patterns(filter),
      resolve: (id, note) => failures.resolve(id, note),
      proposeNote: (signature, projectId) => failures.proposeNote(signature, projectId)
    },

    memory: {
      list: (scope) => latency([...memory.values()].filter((m) => !scope || m.scope === scope).map(clone)),
      save: (entry) => {
        const id = entry.id ?? newId('mem')
        const saved: MemoryEntry = { ...entry, id, createdAt: memory.get(id)?.createdAt ?? Date.now() }
        memory.set(id, saved)
        return latency(clone(saved))
      },
      delete: (id) => {
        memory.delete(id)
        return latency(undefined)
      }
    },

    project: {
      pickDirectory: () => latency(MOCK_PROJECT_PATH, 250),
      // The mock tree ignores `depth`; it only applies the ignore rules.
      tree: (projectPath, _depth, scope) => latency(markIgnored(mockTree(projectPath), ignoreFor(scope)), 200),
      search: (_projectPath, query, scope) => {
        const text = query.trim()
        if (!text) return latency({ matches: [], truncated: false }, 120)
        const ignored = ignoreFor(scope)
        let test: (path: string) => boolean
        if (/[*?]/.test(text)) {
          const re = globToRegExp(text.replace(/^\.\//, ''))
          test = (path) => re.test(path) || re.test(path.slice(path.lastIndexOf('/') + 1))
        } else {
          const needle = text.toLowerCase()
          test = (path) => path.toLowerCase().includes(needle)
        }
        const nameHit = (path: string): number => (path.slice(path.lastIndexOf('/') + 1).toLowerCase().includes(text.toLowerCase()) ? 0 : 1)
        const all = flattenTree(pruneTree(mockTree(MOCK_PROJECT_PATH), ignored)).filter((n) => n.path && test(n.path))
        const matches = all
          .map((n) => ({ path: n.path, type: n.type, ...(n.size !== undefined ? { size: n.size } : {}) }))
          .sort((a, b) => nameHit(a.path) - nameHit(b.path) || a.path.localeCompare(b.path))
        return latency({ matches: matches.slice(0, 200), truncated: matches.length > 200 }, 150)
      },
      previewContext: (_projectPath, context) => {
        const ignored = ignoreFor(context)
        const matches = (file: string, raw: string): boolean => {
          const pattern = trimTrailingSlashes(raw.trim().replace(/^\.\//, ''))
          return /[*?]/.test(pattern) ? globToRegExp(pattern).test(file) : file === pattern || file.startsWith(`${pattern}/`)
        }
        const files = treeFiles(ignored).filter((file) => context.include.some((pattern) => matches(file, pattern)))
        const sensitive = files.filter((file) => isSecretFile(file, file.slice(file.lastIndexOf('/') + 1), false))
        const blocks = files.map((file) => `=== ${file} ===\n${`// ${file}\nexport const placeholder = true\n`.repeat(6)}`)
        const tree = context.includeTree ? `Project tree:\n${treeFiles(ignored).map((f) => `  ${f}`).join('\n')}\n\n` : ''
        let text = tree + blocks.join('\n')
        const truncated = text.length > context.maxBytes
        if (truncated) text = text.slice(0, context.maxBytes)
        return latency({ text, bytes: text.length, files, truncated, ...(sensitive.length ? { sensitive } : {}) }, 250)
      },
      openInFileManager: () => latency(undefined),
      readFile: (_projectPath, file) => {
        if (file.startsWith('/') || file.split('/').includes('..')) return Promise.reject(new Error(`Refusing to read "${file}": it is outside the project folder.`))
        return latency(readMockFile(file), 180)
      }
    },

    git: {
      status: () => latency(repoStatus(), 160),
      diff: (_projectPath, file) => {
        const changed = git.changes.filter((c) => !file || c.path === file)
        return latency(changed.map((c) => `diff --git a/${c.path} b/${c.path}\n--- a/${c.path}\n+++ b/${c.path}\n@@ -1 +1 @@\n-old\n+new\n`).join(''))
      },
      createBranch: (_projectPath, name) => {
        if (gitDisabled) return Promise.reject(new Error('This folder is not a git repository.'))
        const problem = validateBranchName(name.trim(), git.branches)
        if (problem) return Promise.reject(new Error(problem))
        git.branches.add(name.trim())
        git.branch = name.trim()
        return latency(repoStatus(), 300)
      },
      branches: () => latency(mockBranches(), 120),
      fetch: (_projectPath, remote) => {
        if (gitDisabled) return Promise.reject(new Error('This folder is not a git repository.'))
        if (remote !== 'origin') return Promise.reject(new Error(`"${remote}" is not a git remote of this project that Forgeloop can fetch from (https or ssh only).`))
        git.remote.add('release/1.0')
        return latency(mockBranches(), 900)
      },
      pull: ({ remote, branch }) => {
        if (gitDisabled) return Promise.reject(new Error('This folder is not a git repository.'))
        if (remote !== 'origin' || !git.remote.has(branch)) return Promise.reject(new Error(`"${remote}" has no branch "${branch}".`))
        if (git.changes.some((c) => c.code !== '??'))
          return Promise.reject(new Error('You have uncommitted changes to tracked files. Commit or stash them first, so nothing is overwritten.'))
        if (branch === 'develop')
          return Promise.reject(new Error(`"${git.branch}" and ${remote}/${branch} have diverged, so they cannot be fast-forwarded. Nothing was changed; merge or rebase in a terminal.`))
        const before = git.head
        git.head = randomSha()
        return latency({ remote, branch, before, after: git.head, commits: 3, files: 5 }, 1100)
      },
      commit: ({ message, files, runId }) => {
        if (gitDisabled) return Promise.reject(new Error('This folder is not a git repository.'))
        if (!message.trim()) return Promise.reject(new Error('The commit message is empty.'))
        if (files.length === 0) return Promise.reject(new Error('There are no files to commit.'))
        if (/hook-fail/i.test(message)) return Promise.reject(new Error('The pre-commit hook failed:\n  eslint: 2 errors in src/index.ts\nNothing was committed.'))
        const sha = randomSha()
        git.head = sha
        git.changes = git.changes.filter((c) => !files.includes(c.path))
        void engine.recordCommitted(runId, sha, files, message)
        return latency({ sha }, 500)
      }
    },

    spend: {
      today: () => latency(mockToday(), 60),
      allowance: () => latency(mockAllowance(), 60),
      forecast: ({ factoryId, providerId, model }) => {
        try {
          return latency(mockForecast(factoryId, { ...(providerId ? { providerId } : {}), ...(model ? { model } : {}) }), 80)
        } catch (error) {
          return Promise.reject(error)
        }
      }
    },

    scheduler: {
      list: () => {
        const now = Date.now()
        const infos: ScheduleInfo[] = [...factories.values()]
          .filter((f) => f.schedule)
          .map((f) => {
            const schedule = f.schedule as NonNullable<Factory['schedule']>
            const last = engine.summaries().find((r) => r.factoryId === f.id && r.trigger === 'schedule')
            const next = schedule.enabled && settings.schedulerEnabled ? nextRunTime(schedule, now, last?.startedAt) : undefined
            return {
              factoryId: f.id,
              factoryName: f.name,
              schedule: clone(schedule),
              ...(next !== undefined ? { nextRunAt: next } : {}),
              ...(last ? { lastRunAt: last.startedAt, lastRunId: last.id } : {})
            }
          })
        return latency(infos)
      }
    },

    integrations: {
      status: () => latency(IntegrationKindSchema.options.map(integrationStatus), 80),
      setSecret: (kind, secret) => {
        if (!IntegrationKindSchema.safeParse(kind).success) return Promise.reject(new Error('Unknown integration.'))
        if (kind === 'obsidian') return Promise.reject(new Error('Obsidian has no token. Add a vault folder instead.'))
        if (!secret.trim()) return Promise.reject(new Error(`The ${CREDENTIAL_WORD[kind]} is empty.`))
        if (kind === 'slack' && !/^https:\/\/hooks\.slack\.com\/services\/[\w]+\/[\w]+\/[\w]+$/.test(secret.trim())) return Promise.reject(new Error('That is not a Slack incoming-webhook URL. It looks like https://hooks.slack.com/services/T…/B…/…'))
        if (secretBackend() === 'unavailable') return Promise.reject(new Error('Secure storage is unavailable on this machine.'))
        secrets[kind] = secret.trim()
        delete tested[kind]
        return latency(integrationStatus(kind), 200)
      },
      clearSecret: (kind) => {
        if (kind === 'obsidian') return latency(integrationStatus(kind), 120)
        secrets[kind] = undefined
        delete tested[kind]
        return latency(integrationStatus(kind), 120)
      },
      test: async (kind) => {
        const status = integrationStatus(kind)
        if (!status.enabled || !status.configured) return latency(status, 300)
        if (kind === 'obsidian') {
          const read = settings.integrations.obsidian.vaults.map((vault) => `${vault.name}: 12 notes`)
          return latency({ ...status, detail: `Read ${read.join('; ')}.` }, 500)
        }
        requireIntegration(kind)
        const token = secrets[kind] ?? ''
        tested[kind] = {
          account: kind === 'github' ? 'dev-user' : kind === 'typesafe' ? 'TypeSafe · 3 models' : kind === 'linear' ? 'Dev User' : kind === 'slack' ? 'Incoming webhook' : 'Acme workspace',
          warnings:
            kind === 'github' && token.startsWith('ghp_')
              ? ['This is a classic token: it can reach every repository you can. Prefer a fine-grained token limited to Issues and Pull requests on the repositories you use.']
              : []
        }
        return latency(integrationStatus(kind), 700)
      },
      listWork: async (options) => {
        const sources = options?.sources ?? ['github', 'notion', 'linear', 'obsidian']
        const items = []
        const errors: { source: WorkSource; message: string }[] = []
        for (const source of sources) {
          if (!settings.integrations[source].enabled) continue
          try {
            requireIntegration(source)
          } catch (error) {
            errors.push({ source, message: error instanceof Error ? error.message : 'Could not load.' })
            continue
          }
          if (source === 'notion' && !settings.integrations.notion.databaseId) continue
          if (source === 'obsidian') {
            // Like core: only notes of a listed vault, in that vault's inbox folder.
            for (const seed of seeds) {
              const ref = seed.item.ref
              if (ref.source !== 'obsidian') continue
              const vault = settings.integrations.obsidian.vaults.find((v) => v.id === ref.vaultId)
              if (vault?.inboxFolder && ref.path.startsWith(`${vault.inboxFolder}/`)) items.push(clone(seed.item))
            }
            continue
          }
          const owners = settings.integrations.github.owners
          for (const seed of seeds) {
            if (seed.item.ref.source !== source) continue
            if (source === 'github' && owners.length > 0 && !owners.includes((seed.item.container ?? '').split('/')[0] ?? '')) continue
            items.push(clone(seed.item))
          }
        }
        return latency({ items, errors, fetchedAt: Date.now() }, 420)
      },
      getItem: async (ref) => {
        const parsed = WorkItemRefSchema.safeParse(ref)
        if (!parsed.success) throw new Error('That is not a GitHub issue, pull request, Linear issue, Obsidian note or Notion page.')
        requireIntegration(parsed.data.source)
        return latency(clone(detailFrom(seedFor(parsed.data))), 260)
      },
      previewPublish: async (request) => latency(buildPublish(request).preview, 200),
      publish: async (request, digest) => {
        const { preview, path, url } = buildPublish(request)
        if (preview.digest !== digest) throw new Error('The text changed since you looked at it. Open the preview again before sending.')
        void engine.recordPublished(request.runId, preview.destination, url, preview.bytes, path)
        if (preview.target.kind === 'github-pr-description') ci.markDescribed({ repo: preview.target.repo, number: preview.target.number })
        return latency({ url, destination: preview.destination, bytes: preview.bytes }, 600)
      },
      getPrStatus: ci.getPrStatus,
      ciWatches: ci.ciWatches,
      watchPr: ci.watchPr,
      updateWatch: ci.updateWatch,
      unwatchPr: ci.unwatchPr,
      refreshWatch: ci.refreshWatch,
      fixNow: ci.fixNow,
      pushFix: ci.pushFix
    },
    quality: createPreviewQuality(),
    skills: mockSkills.api,

    settings: {
      get: () => latency(clone(settings)),
      set: (input) => {
        const patch = input.autonomy ? { ...input, autonomy: assistedPolicy(input.autonomy) } : input
        const parsed = SettingsSchema.safeParse({ ...settings, ...patch })
        if (!parsed.success) return Promise.reject(new Error(parsed.error.issues[0]?.message ?? 'Invalid settings'))
        for (const kind of IntegrationKindSchema.options) {
          const config = parsed.data.integrations[kind]
          if (!('apiUrl' in config)) continue
          const problem = apiUrlProblem(config.apiUrl)
          if (problem) return Promise.reject(new Error(`${INTEGRATION_LABELS[kind]} address: ${problem}`))
        }
        // The same vault-list rule as core (`shared/obsidian-helpers.ts`).
        const vaultProblem = obsidianVaultsProblem(parsed.data.integrations.obsidian.vaults)
        if (vaultProblem) return Promise.reject(new Error(vaultProblem))
        settings = { ...parsed.data, integrations: { ...parsed.data.integrations, obsidian: { ...parsed.data.integrations.obsidian, vaults: cleanObsidianVaults(parsed.data.integrations.obsidian.vaults) } } }
        return latency(clone(settings))
      }
    },

    onRunEvent: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onMenuCommand: () => () => undefined,
    updates: selfUpdate.updates,
    onUpdateStatus: selfUpdate.onUpdateStatus,
    onAppRunStatus: (listener) => mockAppRun.subscribe(listener),
    setUnsaved: () => undefined // a browser tab has no main process to ask
  }
  return api
}

/** A stand-in for a device screenshot: a phone-shaped picture, so the run view has something to show in `dev:ui`. */
function MOCK_SCREENSHOT(name: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="270" height="560" viewBox="0 0 270 560"><rect width="270" height="560" rx="28" fill="#1d1c1a"/><rect x="12" y="12" width="246" height="536" rx="20" fill="#2b2a28"/><rect x="40" y="70" width="190" height="22" rx="6" fill="#5cc08f"/><rect x="40" y="110" width="140" height="12" rx="6" fill="#6b6762"/><rect x="40" y="136" width="170" height="12" rx="6" fill="#6b6762"/><text x="135" y="520" font-family="sans-serif" font-size="11" text-anchor="middle" fill="#8c8780">${name.replace(/[<>&"]/g, '')}</text></svg>`
  return `data:image/svg+xml;base64,${btoa(svg)}`
}

/** What the preview's manager "thinks": fixed words, so the Manager card and the fix button can be tried without a model. */
/** The preview's scorer: answers with the first label the prompt lists, so a score shows up after a sampled run. */
function cannedScorerProvider(): ModelProvider {
  return {
    id: 'mock-scorer',
    name: 'Mock scorer',
    async *generate(req) {
      const label = /Labels \(answer with exactly one\):\n- ([a-z0-9-]+)/.exec(req.prompt)?.[1] ?? 'none'
      yield { type: 'text', text: `\`\`\`score\nlabel: ${label}\nreason: The answer covers the task as the rubric asks.\n\`\`\`` }
      yield { type: 'usage', usage: { inputTokens: 400, outputTokens: 30 } }
    }
  }
}

function cannedManagerProvider(): ModelProvider {
  return {
    id: 'mock-manager',
    name: 'Mock manager',
    async *generate() {
      yield {
        type: 'text',
        text: JSON.stringify({
          diagnosis: 'The step stopped before it produced a usable answer. Its instructions do not say what a finished answer looks like, so it ended early.',
          cause: 'step-prompt',
          action: 'fix-and-retry',
          fixInstructions: 'Finish the whole answer and end with the final file. State plainly what you changed and why.'
        })
      }
    }
  }
}
