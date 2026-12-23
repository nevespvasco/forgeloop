import { realpath, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import type { BulkRunResult, FactoryApi, RunListFilter, StartRunOptions } from '@shared/api'
import { STANDARD_EXCLUDE } from '@shared/context-defaults'
import { contextIgnore } from '@shared/context-ignore'
import { runDailyLimits, startOfLocalDay } from '@shared/spend'
import { touchRecentProject } from '@shared/recent-projects-helpers'
import { resolveFactory } from '@shared/project-helpers'
import {
  ProjectSchema,
  IntegrationsSettingsSchema,
  AutonomyPolicySchema,
  type AutonomyPolicy,
  newId,
  type AppInfo,
  type SiblingApp,
  type AppRunStatus,
  CustomTemplatePatchSchema,
  type Factory,
  type Project,
  type ProviderConfig,
  type Run,
  type RunTrigger,
  type RunWorkspace,
  type StepRun,
  WorkItemRefSchema,
  type RunEvent,
  type UpdateStatus
} from '@shared/domain'
import { AppError } from './errors'
import { assistedPolicy } from '@shared/autonomy-helpers'
import { createFactoryCatalog } from './factory-catalog'
import { createPlannerService } from './planner-service'
import { resetDataDir } from './store/fs-util'
import { proposedArtifacts, writeArtifact } from './artifacts'
import { suggestCommands } from './context/command-suggestions'
import { buildProjectContext, searchProjectFiles, listTree } from './context/project-context'
import { runDoctor } from './doctor'
import { classifyCiFailure } from './integrations/ci-classify'
import { createCiService, type CiService } from './integrations/ci-service'
import { createIntegrationService, normalizeIntegrationSettings } from './integrations/service'
import { createQualityService, nodeDocker, nodeMapCount, type QualityDeps } from './quality/sonarqube'
import { buildVaultContext, NO_VAULT_TEXT } from './integrations/obsidian-context'
import type { ProposalsResult } from './engine/engine'
import { RunManager } from './engine/run-manager'
import { nodeWorkspace } from './engine/node-workspace'
import { AppRunManager } from './app-run/manager'
import { suggestAppRun } from './app-run/detect'
import { requireLoopbackUrl } from './app-run/web'
import { createAndroidDriver } from './devices/android'
import { createBrowserDriver } from './devices/browser'
import { createIosDriver } from './devices/ios'
import { deviceChecks } from './devices/checks'
import { DeviceManager } from './devices/manager'
import type { DeviceDriver } from './devices/types'
import { runCommand } from './exec'
import { runChecks } from './policy/checks'
import { KillSwitch } from './policy/kill-switch'
import { buildDiffBlock, gitBaseCommit, gitWorktreeAdd, gitDeleteUnpushedBranch, gitWorktreeRemove, gitBranches, gitCommit, gitPendingFiles, gitCreateBranch, gitDiff, gitFetch, gitPull, gitStatus, gitVersion, MAX_STATUS_ENTRIES } from './git'
import { prepareWorkspace } from './workspace'
import { buildMemoryBlock } from './memory'
import { createFailureService } from './failures'
import { createManagerService } from './manager'
import { createScoringService } from './scoring'
import { ScoreStore } from './store/score-store'
import { FailureStore } from './store/failure-store'
import { withPresetModels } from '@shared/model-presets'
import { factoryWithPreset } from '@shared/compare-helpers'
import { applyTemplateUpdate, templateFor, templateUpdateFor } from '@shared/template-updates'
import { exportFactory } from './portability'
import { listProjectFlows, readFlowText, writeProjectFlow } from './project-flows'
import { readProjectFile, stampProjectFiles } from './project-files'
import { listChangedSpecs } from './changed-specs'
import { clearExecutableCache } from './providers/executable'
import type { BridgeLauncher } from './providers/approval-bridge/server'
import { startForgeloopMcp, type McpLauncher } from './mcp/host'
import { ProviderRegistry } from './providers/registry'
import { searchRuns } from './run-search'
import { createSkillService, type SkillService, type SkillServiceDeps } from './skills/service'
import { Scheduler } from './scheduler'
import { createQuotaService } from './quota'
import { createSpendService } from './spend'
import { FileSecretStore, type Cipher } from './store/secrets'
import { restoreFromVersion } from '@shared/factory-versions'
import { FactoryStore, MemoryStore, ProjectStore, ProviderStore, RunStore, SettingsStore, TemplateStore } from './store/stores'
import { TEMPLATES } from './templates'
import { customTemplateFromFactory, viewCustomTemplate } from './templates/custom'
import { startAcpEndpoint, type AcpEndpoint } from './acp-agent/endpoint'
import type { AgentBackend } from './acp-agent/server'
import { createUpdateService, type HostUpdater, type UpdateTiming } from './updates'

/** Things only the host application (Electron) can do. Everything else lives in core. */
/** What the host can do about the other Forgeloop app. No method takes a path or an address from the window. */
export interface SiblingLauncher {
  name: string
  locate(): Promise<boolean>
  /** Start it, or bring it to the front. Throws when it cannot. */
  open(): Promise<void>
  openDownload(): Promise<void>
}

export interface Host {
  dataDir: string
  cipher: Cipher
  appVersion: string
  platform: string
  /** Show a save dialog; returns the chosen path or null. */
  chooseSavePath(defaultName: string): Promise<string | null>
  chooseOpenFile(): Promise<string | null>
  /** `startIn` is where the dialog opens (the folder used last), when there is one. */
  chooseDirectory(startIn?: string): Promise<string | null>
  revealInFileManager(path: string): Promise<void>
  writeTextFile(path: string, text: string): Promise<void>
  readTextFile(path: string): Promise<string>
  /**
   * Wait this long after `init()` before the scheduler and the pull-request watcher start their first tick, so
   * their reads and network calls do not compete with the first paint. Default 0 (immediately), which tests rely on.
   */
  backgroundStartDelayMs?: number
  /** Push a run event to the UI. */
  publish(event: RunEvent): void
  /** The user's home folder (where `~/.claude/skills` lives). Defaults to the OS home; tests pass a temp folder. */
  homeDir?: string
  /**
   * How to start the approval script a CLI provider with command access asks its questions through (ADR-0034).
   * Without it, a command that would need the user's answer is refused, as it always was.
   */
  approvalBridge?: BridgeLauncher
  /** How to start Forgeloop's own MCP script for ACP agents (ADR-0056). Without it agents get no Forgeloop tools. */
  forgeloopMcp?: McpLauncher
  /** How an editor starts `forgeloop-acp`, written to the endpoint file when "Use Forgeloop from editors" is on (ADR-0057). */
  acpRelay?: McpLauncher
  /** Electron's self-updater (ADR-0038). Without it the app reports that this copy cannot update itself. */
  updater?: HostUpdater
  /** Push the app's update status to the UI. */
  publishUpdateStatus?(status: UpdateStatus): void
  /** Push a change in what a project's app is doing (ADR-0065). */
  publishAppRunStatus?(status: AppRunStatus): void
  /**
   * The other Forgeloop app on this machine (ADR-0111). The host fixes everything: which app, where it is looked for, how it is
   * started and which page offers it. Without it the app reports that the other one is not installed.
   */
  sibling?: SiblingLauncher
  /** Open an `http://localhost` address in the user's browser. The host checks the address again. Without it a web step reports that it cannot. */
  openExternal?(url: string): Promise<void>
  /** A PNG of the page at a local address, taken in a window with no access to anything else. Without it the screenshot action reports that it cannot. */
  capturePage?(url: string, delayMs: number, signal: AbortSignal): Promise<Buffer | undefined>
  /** Start the app again, once the reply to the caller has been sent. Used after "Erase everything" (ADR-0062). */
  restart?(): void
}

/** The service layer behind `window.factory`. Pure Node; fully testable without Electron. */
export type AppServices = Omit<FactoryApi, 'onRunEvent' | 'onMenuCommand' | 'onUpdateStatus' | 'onAppRunStatus' | 'setUnsaved'> & {
  /** Run once at startup. */
  init(): Promise<void>
  shutdown(): void
}

/** Test seams: a fake HTTP layer for GitHub / Notion and a fake `gh` executable. Production passes nothing. */
export interface ServiceOptions {
  /** Replaces Docker and the kernel limit the code quality server uses (tests; ADR-0137). */
  quality?: Pick<QualityDeps, 'docker' | 'mapCount' | 'sleep' | 'platform'>
  /**
   * `assisted` (Forgeloop): a person approves; every automatic approval is put back to asking when a policy is saved and again when
   * a run freezes it (ADR-0109). `unrestricted` (default, the autonomous edition and tests): policies are used as saved.
   */
  autonomy?: 'assisted' | 'unrestricted'
  fetch?: typeof fetch
  ghPath?: string
  /** Replaces the GitHub HTTP layer skill import uses (a fake in unit tests of the skill service). */
  skillHttp?: SkillServiceDeps['http']
  /** Where CI job logs may be downloaded from besides the API host (tests use a second local server). */
  logHostAllowed?: (target: URL, api: URL) => boolean
  /** Accept local paths as git remotes when pushing a fix (tests). */
  allowLocalRemote?: boolean
  /** Replaces or adds device drivers (fake drivers in tests). Production passes nothing. */
  deviceDrivers?: DeviceDriver[]
  /** Poll timing for the pull request watcher (tests run it on fake time). */
  ciTiming?: NonNullable<Parameters<typeof createCiService>[0]['timing']>
  /** Timing of the automatic update check (tests run it on fake time). */
  updateTiming?: UpdateTiming
  /**
   * An edition's step right after a run's workspace exists and before its first step (ADR-0093): the filtered environment file,
   * the install. A thrown error stops the start: `manager.start` rejects with that message, no run is recorded, and the worktree
   * and its unpushed branch are removed again (the caller reports the failure).
   */
  afterWorkspace?: (workspace: RunWorkspace, factory: Factory) => Promise<void>
  /** Before a worktree is cut: brings in what the remote has and names that remote (ADR-0174). A throw stops the start. */
  beforeWorkspace?: (factory: Factory) => Promise<string | undefined>
  /** Puts back the files a task may not change, before a verification suite reads the project (ADR-0126). The Autopilot edition supplies it. */
  guardChanges?: (factory: Factory) => Promise<{ file: string; reason: string }[]>
  /** An edition's step after a generate or refine step succeeded: it may write the proposed files into the run's worktree (ADR-0093). */
  applyProposals?: (run: Run, step: StepRun) => Promise<ProposalsResult>
  /** An edition's own way to start the run that fixes failing checks (it works in the task's worktree). Returning nothing leaves it to the default. */
  startCiRun?: (options: StartRunOptions, trigger: RunTrigger) => Promise<{ runId: string } | undefined>
}

/**
 * What an edition built on these services may reach (ADR-0093): the stores and managers that already exist, never a way around
 * them. An edition adds its own methods through `extend` and overrides `init` and `shutdown` to call the base ones.
 */
export interface AppInternals {
  host: Host
  options: ServiceOptions
  settings: SettingsStore
  secrets: FileSecretStore
  projects: ProjectStore
  factories: FactoryStore
  runs: RunStore
  manager: RunManager
  quota: ReturnType<typeof createQuotaService>
  integrations: ReturnType<typeof createIntegrationService>
  ci: CiService
  killSwitch: KillSwitch
  skills: SkillService
  /** The failure ledger and the manager (ADR-0118, ADR-0119), for an edition that lets the manager act (ADR-0120). */
  failures: ReturnType<typeof createFailureService>
  failureManager: ReturnType<typeof createManagerService>
  /** The dev servers and devices started on demand (ADR-0065), for an edition that runs a task's app (ADR-0134). */
  appRuns: AppRunManager
  getFactory(id: string): Promise<Factory | null>
  /** Run events as they are published, for everything that follows a run. Returns the way to stop listening. */
  onRunEvent(listener: (event: RunEvent) => void): () => void
}

/** The paths a run has changed in its folder, as both verification capabilities see them; undefined when it is not a repository. */
async function runChangedPaths(folder: string): Promise<string[] | undefined> {
  const status = await gitStatus(folder)
  return status.isRepo ? status.changes.map((c) => c.path) : undefined
}

export function createAppServices<Extra extends object = Record<never, never>>(
  host: Host,
  options: ServiceOptions = {},
  extend?: (internals: AppInternals, base: AppServices) => Extra
): AppServices & Extra {
  // Every run event goes to the UI and to whoever listens in the app, such as an ACP client (ADR-0057).
  const eventListeners = new Set<(event: RunEvent) => void>()
  const publish = (event: RunEvent): void => {
    host.publish(event)
    for (const listener of eventListeners) {
      try {
        listener(event)
      } catch {
        /* a listener must not break the run */
      }
    }
  }
  const data = (...p: string[]) => join(host.dataDir, ...p)
  const factories = new FactoryStore(data('factories'))
  const templates = new TemplateStore(data('templates'))
  const projects = new ProjectStore(data('projects'))
  const providers = new ProviderStore(data('providers.json'))

  // A factory in a saved project inherits the project's folder and settings live (ADR-0043). Everything that runs, schedules
  // or shows a factory goes through these two, so only `factories.save` and `duplicate` ever see the stored form.
  const effective = async (factory: Factory): Promise<Factory> =>
    factory.projectId ? resolveFactory(factory, await projects.get(factory.projectId)) : factory
  const getFactory = async (id: string): Promise<Factory | null> => {
    const stored = await factories.get(id)
    return stored ? effective(stored) : null
  }
  // What a run (and an export) uses: the factory with the models of the preset it follows, saved or built-in (ADR-0059, ADR-0060).
  const withModels = async (factory: Factory): Promise<Factory> => {
    const current = await settings.get()
    return withPresetModels(factory, current.savedPresets, current.builtInPresetModels)
  }
  const listFactories = async (): Promise<Factory[]> => {
    const stored = await factories.list()
    if (!stored.some((f) => f.projectId)) return stored
    const byId = new Map((await projects.list()).map((p) => [p.id, p]))
    return stored.map((f) => (f.projectId ? resolveFactory(f, byId.get(f.projectId)) : f))
  }
  const settings = new SettingsStore(data('settings.json'))
  const catalog = createFactoryCatalog({ factories, projects, providers, templates, settings, effective })
  const memory = new MemoryStore(data('memory.json'))
  const failures = createFailureService({ store: new FailureStore(data('failures.json')), saveMemory: (entry) => memory.save(entry) })
  const runs = new RunStore(data('runs'))
  const secrets = new FileSecretStore(data('secrets.json'), host.cipher)
  const registry = new ProviderRegistry(providers, secrets, settings, undefined, host.approvalBridge)
  const integrations = createIntegrationService({
    settings: () => settings.get(),
    secrets,
    getRun: (id) => runs.get(id),
    projectVaultId: async (run) => (run.factory.projectId ? (await projects.get(run.factory.projectId))?.obsidianVaultId : undefined),
    // Persisted first, then pushed to the UI, like every other run event.
    appendEvent: async (id, event) => publish(await runs.append(id, event)),
    fetch: options.fetch,
    ghPath: options.ghPath,
    allowLocalRemote: options.allowLocalRemote,
    // The CI service is created after the run manager (it starts runs), which itself needs `integrations`.
    onDescriptionPublished: (ref, sha) => ci?.onDescriptionPublished(ref, sha) ?? Promise.resolve(),
    // ADR-0039: the factory that opens a pull request decides whether it is followed; the app-wide switches still gate it.
    followChecks: async ({ repo, number, autoFix, factoryId }) => {
      const g = (await settings.get()).integrations.github
      if (!ci || !g.enabled || !g.ci?.watch) return undefined
      const fix = autoFix && (g.ci?.autoFix ?? false)
      await ci.api.watchPr({ repo, number }, { autoFix: fix, factoryId })
      return { autoFix: fix, factoryId }
    }
  })
  let ci: CiService | undefined

  const quality = createQualityService({
    secrets,
    fetch: options.fetch,
    docker: options.quality?.docker ?? nodeDocker(),
    mapCount: options.quality?.mapCount ?? nodeMapCount,
    ...(options.quality?.sleep ? { sleep: options.quality.sleep } : {}),
    ...(options.quality?.platform ? { platform: options.quality.platform } : {})
  })
  const skills = createSkillService({
    dataDir: host.dataDir,
    homeDir: host.homeDir ?? homedir(),
    settings: () => settings.get(),
    secrets,
    // Import goes through the integration's host-pinned `ApiHttp`: only the configured GitHub host, caps, token scrubbing.
    http: options.skillHttp ?? (() => integrations.githubHttp()),
    webHosts: () => integrations.githubWebHosts()
  })

  // Rubric scoring (ADR-0147): after a run, on the factory's cheap tier; skipped when a daily limit is reached, and its spend counts.
  const scoring = createScoringService({
    store: new ScoreStore(data('scores.json')),
    resolve: async (factory) => {
      const resolved = await registry.resolve({ tier: 'fast', kind: 'review' }, factory)
      return { provider: resolved.provider, providerId: resolved.providerId, ...(resolved.model ? { model: resolved.model } : {}), ...(resolved.pricing ? { pricing: resolved.pricing } : {}) }
    },
    limitReached: async (factory) =>
      spend.assertCanStart(factory, {}).then(
        () => false,
        () => true
      )
  })
  const spend = createSpendService({
    extraSpend: () => scoring.spendSince(startOfLocalDay()),
    runs,
    providers: () => providers.list(),
    settings: () => settings.get(),
    getFactory: async (id) => { const f = await getFactory(id); return f ? withModels(f) : null },
    firstUsableProvider: async () => {
      for (const candidate of await providers.list()) if (await registry.isUsable(candidate)) return candidate.id
      return undefined
    }
  })

  const quota = createQuotaService({ file: data('quota.json'), providers: () => providers.list(), today: () => spend.today() })

  const devices = new DeviceManager({
    browser: createBrowserDriver(),
    android: createAndroidDriver(),
    ios: createIosDriver(),
    ...Object.fromEntries((options.deviceDrivers ?? []).map((driver) => [driver.kind, driver]))
  })

  const appRuns = new AppRunManager({ devices, publish: (status) => host.publishAppRunStatus?.(status) })

  const killSwitch = new KillSwitch()
  // `manager` below is the run manager; the failure manager (ADR-0119) is declared once it exists.
  const manager = new RunManager({
    runs,
    appRuns,
    ...(host.openExternal || host.capturePage
      ? {
          webBrowser: {
            open: async (url: string) => {
              if (!host.openExternal) throw new AppError('This build cannot open the browser.', 'config')
              await host.openExternal(requireLoopbackUrl(url))
            },
            capture: async (url: string, delayMs: number, signal: AbortSignal) => host.capturePage?.(requireLoopbackUrl(url), delayMs, signal)
          }
        }
      : {}),
    ...(host.forgeloopMcp ? { agentTools: { start: (handler) => startForgeloopMcp(host.forgeloopMcp as McpLauncher, handler) } } : {}),
    workspaceExists: (path) => stat(path).then((s) => s.isDirectory(), () => false),
    getFactory: async (id) => { const f = await getFactory(id); return f ? withModels(f) : null },
    resolveProvider: (selector, factory) => registry.resolve(selector, factory),
    buildFiles: async (factory) => {
      const projectPath = factory.context.projectPath
      if (!projectPath) throw new AppError('This factory uses {{files}} but has no project folder. Choose one in Setup → Project.', 'config')
      return (await buildProjectContext(projectPath, factory.context, (await settings.get()).contextIgnore)).text
    },
    buildVault: async (factory) => {
      const all = await settings.get()
      const project = factory.projectId ? await projects.get(factory.projectId) : undefined
      const vault = all.integrations.obsidian.enabled ? all.integrations.obsidian.vaults.find((v) => v.id === project?.obsidianVaultId) : undefined
      if (!vault) return NO_VAULT_TEXT
      return buildVaultContext(vault, project?.obsidianContext ?? { include: [], maxBytes: 60_000 }, all.contextIgnore)
    },
    // New files in `{{diff}}` follow the same ignore rules as `{{files}}`: the factory's exclusions and the app-wide list.
    buildDiff: async (factory, budget) => buildDiffBlock(factory.context.projectPath, budget, contextIgnore(factory.context, (await settings.get()).contextIgnore)),
    changedPaths: async (factory) => {
      const folder = factory.context.projectPath
      if (!folder) return []
      return (await runChangedPaths(folder).catch(() => undefined)) ?? []
    },
    // What each changed file holds now, so the last verification round reruns only what a fix touched (ADR-0155). Anything short of
    // the full list (no folder, not a repository, a list cut at its cap) throws, and every remembered category then reruns.
    changeStamps: async (factory) => {
      const folder = factory.context.projectPath
      if (!folder) throw new AppError('No project folder to stamp.', 'config')
      const paths = await runChangedPaths(folder)
      if (paths === undefined) throw new AppError('Not a repository: nothing to compare.', 'config')
      if (paths.length >= MAX_STATUS_ENTRIES) throw new AppError('Too many changed files to compare.', 'invalid')
      return stampProjectFiles(folder, paths)
    },
    // A git failure fails the step (a check that could not run); a spec that is gone, a link or outside the folder is only left out (ADR-0156).
    changedSpecs: async (factory, base, planned) => (factory.context.projectPath ? listChangedSpecs(factory.context.projectPath, base, planned) : []),
    ...(options.guardChanges ? { guardChanges: options.guardChanges } : {}),
    buildItem: (origin) => integrations.itemText(origin),
    resolveOrigin: async (ref) => (await integrations.resolveOrigin(ref)).origin,
    assertDailyLimits: (factory, override, providerTierModels) => spend.assertCanStart(factory, override, providerTierModels),
    appProviderTierModels: async () => (await settings.get()).providerTierModels,
    appDailyLimits: async () => runDailyLimits(await settings.get(), await providers.list()),
    appForEach: async () => (await settings.get()).forEach,
    appAutonomy: async () => (await settings.get()).autonomy,
    ...(options.autonomy === 'assisted' ? { clampAutonomy: assistedPolicy } : {}),
    autonomy: { paused: () => killSwitch.paused, runChecks: (commands, cwd, signal) => runChecks(commands, { cwd, signal }) },
    workspace: nodeWorkspace,
    resolveSkills: (factory, names) => skills.resolveForRun(factory, names),
    pullRequests: integrations.pullRequests,
    quality: {
      async analyse({ projectPath }) {
        // The coverage report is read when the project has one from its own tests; the scan never runs them.
        const lcov = await stat(join(projectPath, 'coverage', 'lcov.info')).then(() => true, () => false)
        const name = basename(projectPath)
        const report = await quality.analyse({ projectPath, projectKey: name, projectName: name, lcov })
        return { text: report.text, clean: report.clean }
      }
    },
    judge: { noul: (input) => integrations.judge.noul(input) },
    quota,
    ...(options.applyProposals ? { applyProposals: options.applyProposals } : {}),
    readBase: (path) => gitBaseCommit(path),
    // A comparison run (ADR-0148) works in a worktree of its own at the commit the first run started from, under the factory's
    // worktree folder, or the app's own when the factory has none. Its branch is a fixed token plus the run id.
    prepareWorkspaceAt: async ({ factory, runId, commit }) => {
      const sourcePath = factory.context.projectPath
      if (!sourcePath) throw new AppError('This factory has no project folder, so it cannot be compared.', 'config')
      const made = await gitWorktreeAdd({ projectPath: sourcePath, root: factory.workspace?.worktreeRoot?.trim() || data('worktrees'), branch: `compare/${runId}`, commit })
      return { mode: 'worktree', sourcePath, path: made.path, branch: made.branch }
    },
    withPreset: async (factory, preset) => {
      const current = await settings.get()
      const next = factoryWithPreset(factory, preset, current.savedPresets, current.builtInPresetModels)
      if (!next) throw new AppError('That model preset does not exist.', 'not-found')
      return next
    },
    prepareWorkspace: async (input) => {
      const fetched = await options.beforeWorkspace?.(input.factory)
      const made = await prepareWorkspace({ ...input, ...(fetched ? { fetched } : {}) })
      if (made && options.afterWorkspace) {
        try {
          await options.afterWorkspace(made, input.factory)
        } catch (error) {
          // Nothing ran in it: take the worktree and its never-pushed branch away again, so a failed start leaves nothing behind.
          if (made.mode === 'worktree') {
            await gitWorktreeRemove(made.sourcePath, made.path).catch(() => undefined)
            await gitDeleteUnpushedBranch(made.sourcePath, made.branch).catch(() => undefined)
          }
          throw error
        }
      }
      return made
    },
    runCommand,
    devices,
    buildMemory: async (factory) =>
      buildMemoryBlock(await memory.list(), factory.id, (await settings.get()).memoryBudgetChars, factory.projectId),
    remember: async (factory, step, text) => {
      const entry = await memory.save({
        scope: factory.id,
        title: `${factory.name} · ${step.title}`,
        text: text.length > 2000 ? `${text.slice(0, 2000)}…` : text,
        pinned: false,
        source: undefined
      })
      return entry.id
    },
    maxRunsKept: async () => (await settings.get()).maxRunsKept,
    onRunFinished: async (run) => {
      await failures.record(run, run.factory.projectId)
      // Not awaited: scoring is background work and never holds a run open (ADR-0147).
      void scoring.scoreRun(run)
    },
    publish
  })

  const failureManager = createManagerService({
    failures,
    runs,
    // The cheap tier of the factory's own provider: the diagnosis only reads and answers (ADR-0119).
    resolve: async (factory) => {
      const resolved = await registry.resolve({ tier: 'fast', kind: 'review' }, factory)
      return { provider: resolved.provider, model: resolved.model }
    },
    resumeWithFeedback: (runId, fix) => manager.resumeWithFeedback(runId, fix)
  })

  ci = createCiService({
    settings: () => settings.get(),
    secrets,
    watchFile: data('ci-watches.json'),
    getRun: (id) => runs.get(id),
    appendEvent: async (id, event) => publish(await runs.append(id, event)),
    startRun: async (startOptions, trigger) => (await options.startCiRun?.(startOptions, trigger)) ?? manager.start(startOptions, trigger),
    paused: () => killSwitch.paused,
    classify: (report) => classifyCiFailure(integrations.ciAssist, report),
    fetch: options.fetch,
    ghPath: options.ghPath,
    logHostAllowed: options.logHostAllowed,
    allowLocalRemote: options.allowLocalRemote,
    timing: options.ciTiming
  })
  const ciService = ci

  const updates = createUpdateService({
    currentVersion: host.appVersion,
    updater: host.updater,
    settings: () => settings.get(),
    activeRuns: () => manager.listActive().length,
    publish: (status) => host.publishUpdateStatus?.(status),
    timing: options.updateTiming
  })

  const scheduler = new Scheduler({
    // An archived factory never fires (ADR-0044).
    listFactories: async () => (await listFactories()).filter((f) => !f.archivedAt),
    start: (options, trigger) => manager.start(options, trigger),
    isRunActive: (runId) => manager.isActive(runId),
    getSettings: () => settings.get(),
    lastScheduledRun: async (factoryId) => {
      const last = (await runs.list()).find((r) => r.factoryId === factoryId && r.trigger === 'schedule')
      return last ? { id: last.id, startedAt: last.startedAt } : undefined
    }
  })

  // Archiving and cleaning up (ADR-0044). A run that is still active is never touched.
  const bulkRuns = async (ids: string[], act: (id: string) => Promise<boolean>): Promise<BulkRunResult> => {
    let done = 0
    let skipped = 0
    for (const id of new Set(ids)) {
      if (manager.isActive(id) || !(await act(id).catch(() => false))) skipped += 1
      else done += 1
    }
    return { done, skipped }
  }
  const archiveOrDeleteRuns = async (ids: string[], mode: 'delete' | 'archive'): Promise<void> => {
    await bulkRuns(ids, mode === 'delete' ? async (id) => (await runs.delete(id), true) : (id) => runs.setArchived(id, Date.now()))
  }
  const assertNoActiveRuns = (match: (r: { factoryId: string; projectId?: string }) => boolean, what: string): void => {
    if (manager.listActive().some(match)) throw new AppError(`Cancel the running runs of ${what} first.`, 'invalid')
  }
  const removeFactory = async (id: string, mode: 'delete' | 'archive'): Promise<void> => {
    assertNoActiveRuns((r) => r.factoryId === id, 'this factory')
    await archiveOrDeleteRuns((await runs.list()).filter((r) => r.factoryId === id).map((r) => r.id), mode)
    await factories.delete(id)
    await memory.deleteScope(id)
  }

  /** The gallery: shipped templates the user did not replace, then theirs. */
  const galleryTemplates = async () => {
    const mine = await templates.list()
    const replaced = new Set(mine.map((t) => t.replaces).filter((id): id is string => !!id))
    return [...TEMPLATES.filter((t) => !replaced.has(t.id)), ...mine.map(viewCustomTemplate)]
  }

  const requireFactory = async (id: string): Promise<Factory> => {
    const factory = await getFactory(id)
    if (!factory) throw new AppError('Factory not found.', 'not-found')
    return factory
  }

  /** The project that has this folder, or a new one named after it (or `name`). */
  const projectForFolder = async (path: string, name?: string): Promise<Project> => {
    if (!isAbsolute(path)) throw new AppError('A project needs the full path of its folder.', 'invalid')
    const existing = (await projects.list()).find((p) => p.path === path)
    if (existing) return existing
    const now = Date.now()
    const saved = await projects.save(
      ProjectSchema.parse({
        id: newId('prj'),
        name: name?.trim() || basename(path) || path,
        path,
        context: { include: [], exclude: [...STANDARD_EXCLUDE], maxBytes: 60_000, includeTree: true },
        createdAt: now,
        updatedAt: now
      })
    )
    await settings.set({ recentProjects: touchRecentProject((await settings.get()).recentProjects, path, now) })
    return saved
  }


  const loadRunStep = async (runId: string, path: string) => {
    const run = await runs.get(runId)
    const step = run?.stepRuns.find((s) => s.path === path)
    if (!run || !step) throw new AppError('Run or step not found.', 'not-found')
    return { run, step }
  }

  let startTimer: ReturnType<typeof setTimeout> | undefined

  // Forgeloop as an ACP agent (ADR-0057): listening only while the setting is on.
  let acpEndpoint: AcpEndpoint | undefined
  let acpSync: Promise<void> = Promise.resolve()
  const acpBackend: AgentBackend = {
    version: host.appVersion,
    projects: async () => (await projects.list()).filter((p) => !p.archivedAt).map((p) => ({ id: p.id, name: p.name, path: p.path })),
    factories: async (projectId) =>
      (await listFactories()).filter((f) => f.projectId === projectId && !f.archivedAt).map((f) => ({ id: f.id, name: f.name, ...(f.description ? { description: f.description } : {}) })),
    startRun: (factoryId, input) => manager.start({ factoryId, input }, 'acp'),
    cancelRun: (runId) => manager.cancel(runId),
    resolveApproval: (runId, path, decision) => manager.resolveApproval(runId, path, decision),
    onEvent: (listener) => (eventListeners.add(listener), () => void eventListeners.delete(listener)),
    getRun: (runId) => runs.get(runId),
    events: (runId) => runs.events(runId),
    recentRuns: async (limit) => (await runs.list()).slice(0, limit)
  }
  const syncAcpAgent = (): Promise<void> => {
    acpSync = acpSync.then(async () => {
      const wanted = (await settings.get()).acpAgent === true
      if (wanted && !acpEndpoint) acpEndpoint = await startAcpEndpoint({ dataDir: host.dataDir, backend: acpBackend, launcher: host.acpRelay })
      else if (!wanted && acpEndpoint) {
        const endpoint = acpEndpoint
        acpEndpoint = undefined
        await endpoint.close()
      }
    }).catch(() => undefined)
    return acpSync
  }

  /** Everything that starts work by itself: the start-up timer, schedules, followed checks and the update check. */
  const stopBackgroundWork = (): void => {
    if (startTimer) clearTimeout(startTimer)
    scheduler.stop()
    ciService.stop()
    updates.stop()
  }

  /**
   * A policy that came over the bridge is untrusted and may be partial: the schema fills its defaults, so it is read with the
   * schema before it is clamped. One that does not parse is passed on as it came, and the store's own validation refuses it.
   */
  const clampIncomingAutonomy = (raw: AutonomyPolicy): AutonomyPolicy => {
    const parsed = AutonomyPolicySchema.safeParse(raw)
    return parsed.success ? assistedPolicy(parsed.data) : raw
  }

  /**
   * The assisted app no longer has project autopilot or automatic approval (ADR-0110): forget what an older version stored.
   * Idempotent, and it only writes when something differs.
   */
  const dropRemovedAutonomy = async (): Promise<void> => {
    await rm(data('autopilot.json'), { force: true }).catch(() => undefined)
    // The schema no longer has the field, so reading a project drops it and saving writes the file without it.
    for (const project of await projects.list()) await projects.save(project)
    const current = (await settings.get()).autonomy
    if (current && JSON.stringify(assistedPolicy(current)) !== JSON.stringify(current)) await settings.set({ autonomy: assistedPolicy(current) })
    for (const factory of await factories.list()) {
      if (factory.autonomy && JSON.stringify(assistedPolicy(factory.autonomy)) !== JSON.stringify(factory.autonomy)) await factories.save({ ...factory, autonomy: assistedPolicy(factory.autonomy) })
    }
  }

  const planner = createPlannerService({ registry, settings, skills, assist: integrations.assist })

  const services: AppServices = {
    async init() {
      if (options.autonomy === 'assisted') await dropRemovedAutonomy()
      await manager.recoverInterrupted()
      await syncAcpAgent()
      const startBackground = (): void => {
        scheduler.start()
        ciService.start()
        updates.start()
      }
      const delay = host.backgroundStartDelayMs ?? 0
      if (delay > 0) {
        startTimer = setTimeout(startBackground, delay)
        startTimer.unref()
      } else startBackground()
    },
    shutdown() {
      stopBackgroundWork()
      manager.cancelAll()
      void acpEndpoint?.close()
      void appRuns.stopAll() // the dev servers it started end with it; the stop signal goes out before this returns
      void devices.releaseAll() // best effort: devices Forgeloop booted should not outlive the app
    },

    app: {
      async info(): Promise<AppInfo> {
        return { version: host.appVersion, platform: host.platform, secretBackend: await secrets.backend(), dataDir: host.dataDir }
      },
      async sibling(): Promise<SiblingApp> {
        const other = host.sibling
        if (!other) return { name: 'the other Forgeloop app', installed: false }
        return { name: other.name, installed: await other.locate().catch(() => false) }
      },
      async openSibling() {
        const other = host.sibling
        if (!other || !(await other.locate().catch(() => false))) throw new AppError('The other app is not installed on this computer.', 'not-found')
        try {
          await other.open()
        } catch (error) {
          throw new AppError(`${other.name} could not be started. ${error instanceof Error ? error.message : ''}`.trim(), 'unknown', { retryable: true, cause: error })
        }
      },
      async openSiblingDownload() {
        if (!host.sibling) throw new AppError('This build cannot open the browser.', 'config')
        await host.sibling.openDownload()
      },
      async resetAll() {
        // Never under a run in flight: it would lose its history half way, and its command or model call keeps going.
        if (manager.listActive().length > 0) throw new AppError('A run is still active. Stop it or wait for it to finish, then try again.', 'invalid')
        // Nothing may write into the folder while it is emptied, and everything cached in memory is dropped by the restart.
        stopBackgroundWork()
        await acpEndpoint?.close()
        acpEndpoint = undefined
        await appRuns.stopAll()
        await devices.releaseAll()
        await resetDataDir(host.dataDir)
        host.restart?.()
      },
      doctor: () => {
        clearExecutableCache() // the user is checking their setup: look at the disk, not at the last answer
        return runDoctor({
          dataDir: host.dataDir,
          secretBackend: () => secrets.backend(),
          providers: () => providers.list(),
          hasSecret: (id) => secrets.has(id),
          settings: () => settings.get(),
          gitVersion,
          integrations: () => integrations.doctorChecks(),
          devices: async () => deviceChecks()
        })
      }
    },

    appRun: {
      status: async () => appRuns.status(),
      async suggest(projectId) {
        return suggestAppRun((await catalog.requireProject(projectId)).path)
      },
      async start(projectId) {
        const project = await catalog.requireProject(projectId)
        if (project.archivedAt) throw new AppError('This project is archived. Restore it to run its app.', 'invalid')
        if (!project.runApp) throw new AppError('Choose where to run the app first (web, Android or iOS).', 'config')
        return appRuns.start(project.id, project.path, project.runApp)
      },
      stop: (projectId) => appRuns.stop(projectId),
      async open(projectId) {
        // The address is the one the running server answers on: nothing the caller sends can reach the browser.
        const url = appRuns.runningUrl(projectId)
        if (!url) throw new AppError('The web app is not running.', 'invalid')
        if (!host.openExternal) throw new AppError('This build cannot open the browser.', 'config')
        await host.openExternal(requireLoopbackUrl(url))
      },
      output: async (projectId) => appRuns.output(projectId)
    },

    devices: {
      list: () => devices.list()
    },

    factories: {
      list: () => listFactories(),
      get: (id) => getFactory(id),
      save: (factory) => catalog.save(options.autonomy === 'assisted' && factory.autonomy ? { ...factory, autonomy: clampIncomingAutonomy(factory.autonomy) } : factory),
      async delete(id, options) {
        await removeFactory(id, options?.runs ?? 'archive')
      },
      versions: async (id) => {
        await requireFactory(id)
        return factories.versions(id)
      },
      async restoreVersion(id, versionId) {
        const current = await requireFactory(id)
        const snapshot = await factories.version(id, versionId)
        if (!snapshot) throw new AppError('That version is no longer there.', 'not-found')
        // Through the same save as an edit, so names stay unique and project-owned fields stay out of the stored copy.
        return catalog.save(restoreFromVersion(snapshot, current, Date.now()))
      },
      archive: (id, archived) => catalog.archive(id, archived),
      duplicate: (id, projectId) => catalog.duplicate(id, projectId),
      createFromTemplate: (templateId, name, projectId) => catalog.createFromTemplate(templateId, name, projectId),
      async templateUpdate(id) {
        return templateUpdateFor(await requireFactory(id), await galleryTemplates()) ?? null
      },
      async applyTemplateUpdate(id, version) {
        const factory = await requireFactory(id)
        const template = templateFor(factory.templateId, await galleryTemplates())
        if (!template) throw new AppError('The template of this factory is no longer there.', 'not-found')
        if ((template.version ?? 1) !== version) throw new AppError('The template changed again since you looked. Look at what changed once more.', 'invalid')
        if ((template.version ?? 1) <= (factory.templateVersion ?? 1)) throw new AppError('This factory already has that version of its template.', 'invalid')
        const known = new Set((await providers.list()).map((p) => p.id))
        return catalog.save(applyTemplateUpdate(factory, template, known))
      },
      async exportToFile(id) {
        const factory = await requireFactory(id)
        const target = await host.chooseSavePath(`${factory.name.replace(/[^\w.-]+/g, '-').toLowerCase()}.factory.json`)
        if (!target) return null
        await host.writeTextFile(target, exportFactory(await withModels(factory)))
        return target
      },
      async exportToText(id) {
        return exportFactory(await withModels(await requireFactory(id)))
      },
      async importFromFile(projectId) {
        const project = await catalog.requireProject(projectId)
        const source = await host.chooseOpenFile()
        if (!source) return null
        return catalog.importText(await host.readTextFile(source), project.id)
      },
      importFromText: (json, projectId) => catalog.importText(json, projectId),
      async exportToProject(id) {
        return writeProjectFlow(await requireFactory(id))
      },
      async suggestCommands(id) {
        return suggestCommands((await requireFactory(id)).context.projectPath)
      },
      async listProjectFlows(projectPath) {
        return listProjectFlows(projectPath, new Set((await providers.list()).map((p) => p.id)))
      },
      async importFromProject(projectPath, file) {
        const text = await readFlowText(projectPath, file)
        // The file is read and checked before a project is made for its folder.
        return catalog.importText(text, () => projectForFolder(projectPath))
      }
    },

    projects: {
      list: () => projects.list(),
      get: (id) => projects.get(id),
      async save(project) {
        if (!isAbsolute(project.path)) throw new AppError('A project needs the full path of its folder.', 'invalid')
        const existing = await projects.get(project.id)
        // A project may only pick a vault that Settings lists (ADR-0109). One it already had stays valid even if the vault was removed since, so an unrelated save never fails.
        if (project.obsidianVaultId !== undefined && project.obsidianVaultId !== existing?.obsidianVaultId) {
          const vaults = (await settings.get()).integrations.obsidian.vaults
          if (!vaults.some((vault) => vault.id === project.obsidianVaultId)) throw new AppError('That Obsidian vault is not in Settings → Integrations.', 'invalid')
        }
        const saved = await projects.save({ ...project, createdAt: existing?.createdAt ?? project.createdAt, updatedAt: Date.now() })
        if (saved.path !== existing?.path) {
          await settings.set({ recentProjects: touchRecentProject((await settings.get()).recentProjects, saved.path, Date.now()) })
        }
        return saved
      },
      async delete(id, options) {
        // The project and every factory in it go; their runs are deleted or kept in History, archived (ADR-0044).
        const mode = options?.runs ?? 'archive'
        assertNoActiveRuns((r) => r.projectId === id, 'this project')
        const inside = (await factories.list()).filter((f) => f.projectId === id)
        for (const factory of inside) await removeFactory(factory.id, mode)
        await archiveOrDeleteRuns((await runs.list()).filter((r) => r.projectId === id).map((r) => r.id), mode)
        await appRuns.forget(id)
        await projects.delete(id)
      },
      async archive(id, archived) {
        const project = await projects.get(id)
        if (!project) throw new AppError('Project not found.', 'not-found')
        for (const factory of await factories.list()) {
          if (factory.projectId === id) await catalog.setArchived(factory, archived)
        }
        if (archived) await appRuns.stop(id)
        const next = { ...project, updatedAt: Date.now() }
        if (archived) next.archivedAt = Date.now()
        else delete next.archivedAt
        return projects.save(next)
      },
      createFromFolder: (path, name) => projectForFolder(path, name),
      async factoriesUsing(id) {
        return (await listFactories()).filter((f) => f.projectId === id)
      }
    },

    templates: {
      list: () => galleryTemplates(),
      async saveFromFactory(factoryId, details) {
        const patch = CustomTemplatePatchSchema.safeParse(details ?? {})
        if (!patch.success) throw new AppError('Those template details are not valid.', 'invalid', { cause: patch.error })
        const source = await withModels(await requireFactory(factoryId))
        return viewCustomTemplate(await templates.save(customTemplateFromFactory(source, patch.data)))
      },
      async update(id, details) {
        const patch = CustomTemplatePatchSchema.safeParse(details)
        if (!patch.success) throw new AppError('Those template details are not valid.', 'invalid', { cause: patch.error })
        const existing = await templates.get(id)
        if (!existing) throw new AppError('Template not found. Only templates you saved can be edited.', 'not-found')
        return viewCustomTemplate(await templates.save({ ...existing, ...patch.data, updatedAt: Date.now() }))
      },
      delete: (id) => templates.delete(id),
      async saveFromShape(shape, target, details) {
        const patch = CustomTemplatePatchSchema.safeParse(details ?? {})
        if (!patch.success) throw new AppError('Those template details are not valid.', 'invalid', { cause: patch.error })
        // Built from the same function as "Save as template", so what the UI sends can never smuggle in a folder or a switch.
        const built = customTemplateFromFactory(shape, patch.data)
        if (target.mode === 'copy') return viewCustomTemplate(await templates.save(built))
        const mine = await templates.list()
        const existing = mine.find((t) => t.id === target.id)
        // Each save of the steps is a new version, which factories made from it are offered (ADR-0149).
        if (existing) return viewCustomTemplate(await templates.save({ ...built, id: existing.id, createdAt: existing.createdAt, version: existing.version + 1, ...(existing.replaces ? { replaces: existing.replaces } : {}) }))
        if (!TEMPLATES.some((t) => t.id === target.id)) throw new AppError('Template not found.', 'not-found')
        // A shipped template: your edited copy takes its place in the gallery; an earlier copy is updated, not duplicated.
        const earlier = mine.find((t) => t.replaces === target.id)
        return viewCustomTemplate(await templates.save({ ...built, id: earlier?.id ?? built.id, createdAt: earlier?.createdAt ?? built.createdAt, version: (earlier?.version ?? 1) + 1, replaces: target.id }))
      },
      async restoreShipped(shippedId) {
        for (const t of await templates.list()) if (t.replaces === shippedId) await templates.delete(t.id)
      }
    },

    providers: {
      list: () => registry.views(),
      async save(provider: ProviderConfig) {
        const saved = await providers.save(provider)
        return registry.view(saved.id)
      },
      async delete(id) {
        await providers.delete(id)
        await secrets.delete(id)
      },
      async setSecret(id, secret) {
        if (!secret.trim()) throw new AppError('The key is empty.', 'invalid')
        if (!(await providers.get(id))) throw new AppError('Provider not found.', 'not-found')
        await secrets.set(id, secret.trim())
        return registry.view(id)
      },
      async clearSecret(id) {
        await secrets.delete(id)
        return registry.view(id)
      },
      test: (id, model) => registry.test(id, model),
      listModels: (id) => registry.listModels(id)
    },

    autonomy: {
      async paused() {
        return killSwitch.paused
      },
      async setPaused(paused) {
        killSwitch.set(paused === true)
      }
    },

    runs: {
      start: (options) => manager.start(options),
      async cancel(runId) {
        manager.cancel(runId)
      },
      async resolveApproval(runId, path, decision) {
        manager.resolveApproval(runId, path, decision)
      },
      async list(filter?: RunListFilter) {
        const all = await runs.list()
        const q = filter?.query?.trim().toLowerCase()
        const archived = filter?.archived ?? 'hide'
        const filtered = all.filter(
          (r) =>
            (archived === 'include' || (archived === 'only') === !!r.archivedAt) &&
            (!filter?.projectId || r.projectId === filter.projectId) &&
            (!filter?.factoryId || r.factoryId === filter.factoryId) &&
            (!filter?.status || r.status === filter.status) &&
            (!filter?.openFollowUps || (r.openFollowUps ?? 0) > 0) &&
            (!q || r.input.toLowerCase().includes(q) || r.factoryName.toLowerCase().includes(q))
        )
        return filter?.limit ? filtered.slice(0, filter.limit) : filtered
      },
      get: (runId) => runs.get(runId),
      events: (runId) => runs.events(runId),
      async delete(runId) {
        if (manager.isActive(runId)) throw new AppError('Cancel the run before deleting it.', 'invalid')
        await runs.delete(runId)
      },
      archive: (runIds, archived) => bulkRuns(runIds, (id) => runs.setArchived(id, archived ? Date.now() : undefined)),
      deleteMany: (runIds) =>
        bulkRuns(runIds, async (id) => {
          await runs.delete(id)
          return true
        }),
      async active() {
        return manager.listActive()
      },
      rerun: (runId) => manager.rerun(runId),
      compare: (runId, options) => manager.compare(runId, options),
      resume: (runId) => manager.resume(runId),
      dismissFollowUp: (runId, followUpId) => manager.dismissFollowUp(runId, followUpId),
      search: (query, limit) => searchRuns(runs, query, limit),
      async screenshot(runId, name) {
        const png = await runs.readScreenshot(runId, name)
        return png ? `data:image/png;base64,${png.toString('base64')}` : null
      },
      async exportToFile(runId) {
        const run = await runs.get(runId)
        if (!run) throw new AppError('Run not found.', 'not-found')
        const target = await host.chooseSavePath(`run-${run.id}.json`)
        if (!target) return null
        const events = await runs.events(runId)
        await host.writeTextFile(target, JSON.stringify({ run: redactRun(run), events }, null, 2))
        return target
      },
      async artifacts(runId, path) {
        const { run, step } = await loadRunStep(runId, path)
        return proposedArtifacts(runId, path, step, run.factory.context.projectPath)
      },
      async applyArtifact(runId, artifact) {
        const run = await runs.get(runId)
        if (!run) throw new AppError('Run not found.', 'not-found')
        // Trust only what the run recorded, never the content sent back from the UI.
        const trusted = (await proposedArtifacts(runId, artifact.path, run.stepRuns.find((s) => s.path === artifact.path), undefined)).find((a) => a.file === artifact.file)
        if (!trusted) throw new AppError('That file was not proposed by this step.', 'invalid')
        if (trusted.incomplete) throw new AppError('That file looks cut short (its block never closed), so it is not applied. Run the step again to get the whole file.', 'invalid')
        const result = await writeArtifact(run.factory.context.projectPath, trusted)
        await runs.append(runId, { type: 'artifact.applied', file: result.file, bytes: result.bytes })
        return { file: result.file, created: result.created }
      }
    },

    planner,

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
      list: (scope) => memory.list(scope),
      save: (entry) => memory.save(entry),
      delete: (id) => memory.delete(id)
    },

    project: {
      async pickDirectory() {
        const recent = [...((await settings.get()).recentProjects ?? [])].sort((a, b) => b.lastUsedAt - a.lastUsedAt)[0]
        return host.chooseDirectory(recent?.path)
      },
      async tree(projectPath, depth, scope) {
        return listTree(projectPath, depth, scope ?? {}, (await settings.get()).contextIgnore)
      },
      async search(projectPath, query, scope) {
        return searchProjectFiles(projectPath, query, scope ?? {}, (await settings.get()).contextIgnore)
      },
      async previewContext(projectPath, context) {
        return buildProjectContext(projectPath, context, (await settings.get()).contextIgnore)
      },
      openInFileManager: (path) => host.revealInFileManager(path),
      readFile: (projectPath, file) => readProjectFile(projectPath, file)
    },

    git: {
      status: (projectPath) => gitStatus(projectPath),
      diff: (projectPath, file) => gitDiff(projectPath, file),
      createBranch: (projectPath, name) => gitCreateBranch(projectPath, name),
      branches: (projectPath) => gitBranches(projectPath),
      fetch: (projectPath, remote) => gitFetch({ projectPath, remote }),
      async pull({ projectPath, remote, branch }) {
        // A run reads and writes this folder; changing files under it would corrupt its context and its artifacts.
        const resolve = (path: string): Promise<string> => realpath(path).catch(() => path)
        const target = await resolve(projectPath)
        if ((await Promise.all(manager.activeProjectPaths().map(resolve))).includes(target))
          throw new AppError('A run is using this folder. Wait for it to finish or cancel it, then pull.', 'invalid')
        // Only these three fields cross from the renderer: never the test-only `allowLocalRemote`.
        return gitPull({ projectPath, remote, branch })
      },
      async commit({ projectPath, message, files, runId }) {
        // Check the run first so a bad id cannot leave a commit without its audit entry.
        if (runId && !(await runs.get(runId))) throw new AppError('Run not found.', 'not-found')
        const result = await gitCommit({ projectPath, message, files })
        if (runId) await runs.append(runId, { type: 'git.committed', sha: result.sha, files: [...new Set(files)], message: message.trim() })
        return result
      }
    },

    scheduler: { list: () => scheduler.list() },

    spend: {
      today: () => spend.today(),
      forecast: (options) => spend.forecast(options),
      allowance: () => quota.allowance()
    },

    integrations: { ...integrations.api, ...ciService.api },
    quality: {
      status: () => quality.status(),
      setup: (setupOptions) => quality.setup(setupOptions),
      stop: () => quality.stop(),
      async analyse(projectId) {
        const project = await projects.get(projectId)
        if (!project) throw new AppError('That project does not exist.', 'not-found')
        // The coverage report is read when the project has one from its own tests; the scan never runs them.
        const lcov = await stat(join(project.path, 'coverage', 'lcov.info')).then(() => true, () => false)
        return quality.analyse({ projectPath: project.path, projectKey: project.name || project.id, projectName: project.name || project.id, lcov })
      }
    },
    skills: {
      list: (query) => skills.list(query),
      preview: (ref, query) => skills.preview(ref, query),
      trust: (ref, sha256, query) => skills.trust(ref, sha256, query),
      untrust: (ref, query) => skills.untrust(ref, query),
      trustMany: (items, query) => skills.trustMany(items, query),
      scannerStatus: () => skills.scannerStatus(),
      setScannerToken: (token) => skills.setScannerToken(token),
      clearScannerToken: () => skills.clearScannerToken(),
      deepScan: (ref, query) => skills.deepScan(ref, query),
      previewImport: (url) => skills.previewImport(url),
      commitImport: (token) => skills.commitImport(token),
      removeImported: (name) => skills.removeImported(name)
    },

    updates: {
      status: async () => updates.status(),
      check: () => updates.check(),
      install: () => updates.install()
    },

    settings: {
      get: () => settings.get(),
      // async so that a validation error rejects instead of throwing before a promise exists
      set: async (input) => {
        const patch = options.autonomy === 'assisted' && input.autonomy ? { ...input, autonomy: clampIncomingAutonomy(input.autonomy) } : input
        const saved = await settings.set(
          patch.integrations
            ? { ...patch, integrations: normalizeIntegrationSettings(IntegrationsSettingsSchema.parse(patch.integrations)) }
            : patch
        )
        if ('acpAgent' in patch) await syncAcpAgent()
        return saved
      }
    }
  }
  if (!extend) return services as AppServices & Extra
  const internals: AppInternals = {
    host, options, settings, secrets, projects, factories, runs, manager, quota, integrations, ci: ciService, killSwitch, skills, failures, failureManager, appRuns, getFactory,
    onRunEvent: (listener) => (eventListeners.add(listener), () => void eventListeners.delete(listener))
  }
  return { ...services, ...extend(internals, services) } as AppServices & Extra
}

/** Run exports contain prompts and outputs but never credentials; drop the project path to avoid leaking local layout. */
function redactRun(run: Run): Run {
  return { ...run, factory: { ...run.factory, context: { ...run.factory.context, projectPath: undefined } } }
}
