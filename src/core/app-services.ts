import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import type { BreakdownRequest, BulkRunResult, FactoryApi, ProposeSetupRequest, RunListFilter, TierSuggestionRequest } from '@shared/api'
import { STANDARD_EXCLUDE } from '@shared/context-defaults'
import { runDailyLimits } from '@shared/spend'
import { applyFactoryDefaults } from '@shared/factory-defaults-helpers'
import { touchRecentProject } from '@shared/recent-projects-helpers'
import { resolveFactory, toStoredFactory } from '@shared/project-helpers'
import {
  FactorySchema,
  ProjectSchema,
  IntegrationsSettingsSchema,
  newId,
  isFactoryNameTaken,
  uniqueFactoryName,
  type AppInfo,
  type AppRunStatus,
  CustomTemplatePatchSchema,
  type Factory,
  type Project,
  type FactoryTemplate,
  type ProviderConfig,
  type Run,
  type RunEvent,
  type UpdateStatus
} from '@shared/domain'
import { AppError } from './errors'
import { resetDataDir } from './store/fs-util'
import { proposedArtifacts, writeArtifact } from './artifacts'
import { suggestCommands } from './context/command-suggestions'
import { buildProjectContext, searchProjectFiles, listTree } from './context/project-context'
import { runDoctor } from './doctor'
import { classifyCiFailure } from './integrations/ci-classify'
import { createCiService, type CiService } from './integrations/ci-service'
import { createIntegrationService, normalizeIntegrationSettings } from './integrations/service'
import { RunManager } from './engine/run-manager'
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
import { buildDiffBlock, gitBranches, gitCommit, gitCreateBranch, gitDiff, gitFetch, gitPull, gitStatus, gitVersion } from './git'
import { prepareWorkspace } from './workspace'
import { buildMemoryBlock } from './memory'
import { ProposeSetupRequestSchema, TierSuggestionRequestSchema, breakdownGoal, proposeSetupFromTask, suggestSkillsJudged, suggestStepTiers, suggestStepTiersJudged } from './planner'
import { withPresetModels } from '@shared/model-presets'
import { exportFactory, importFactory, scrubStepProviders, stripAfterOpenAutoFix } from './portability'
import { listProjectFlows, readFlowText, writeProjectFlow } from './project-flows'
import { readProjectFile } from './project-files'
import { clearExecutableCache } from './providers/executable'
import type { BridgeLauncher } from './providers/approval-bridge/server'
import type { McpLauncher } from './mcp/host'
import { ProviderRegistry } from './providers/registry'
import { searchRuns } from './run-search'
import { createSkillService, type SkillServiceDeps } from './skills/service'
import { Scheduler } from './scheduler'
import { createSpendService } from './spend'
import { FileSecretStore, type Cipher } from './store/secrets'
import { FactoryStore, MemoryStore, ProjectStore, ProviderStore, RunStore, SettingsStore, TemplateStore } from './store/stores'
import { TEMPLATES } from './templates'
import { customTemplateFromFactory, viewCustomTemplate } from './templates/custom'
import { startAcpEndpoint, type AcpEndpoint } from './acp-agent/endpoint'
import type { AgentBackend } from './acp-agent/server'
import { createUpdateService, type HostUpdater, type UpdateTiming } from './updates'

/** Things only the host application (Electron) can do. Everything else lives in core. */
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
  /** Open an `http://localhost` address in the user's browser. The host checks the address again. Without it a web step reports that it cannot. */
  openExternal?(url: string): Promise<void>
  /** A PNG of the page at a local address, taken in a window with no access to anything else. Without it the screenshot action reports that it cannot. */
  capturePage?(url: string, delayMs: number, signal: AbortSignal): Promise<Buffer | undefined>
  /** Start the app again, once the reply to the caller has been sent. Used after "Erase everything" (ADR-0062). */
  restart?(): void
}

/** The service layer behind `window.factory`. Pure Node; fully testable without Electron. */
export type AppServices = Omit<FactoryApi, 'onRunEvent' | 'onMenuCommand' | 'onUpdateStatus' | 'onAppRunStatus'> & {
  /** Run once at startup. */
  init(): Promise<void>
  shutdown(): void
}

/** Test seams: a fake HTTP layer for GitHub / Notion and a fake `gh` executable. Production passes nothing. */
export interface ServiceOptions {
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
}

export function createAppServices(host: Host, options: ServiceOptions = {}): AppServices {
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
  const memory = new MemoryStore(data('memory.json'))
  const runs = new RunStore(data('runs'))
  const secrets = new FileSecretStore(data('secrets.json'), host.cipher)
  const registry = new ProviderRegistry(providers, secrets, settings, undefined, host.approvalBridge)
  const integrations = createIntegrationService({
    settings: () => settings.get(),
    secrets,
    getRun: (id) => runs.get(id),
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

  const skills = createSkillService({
    dataDir: host.dataDir,
    homeDir: host.homeDir ?? homedir(),
    settings: () => settings.get(),
    // Import goes through the integration's host-pinned `ApiHttp`: only the configured GitHub host, caps, token scrubbing.
    http: options.skillHttp ?? (() => integrations.githubHttp()),
    webHosts: () => integrations.githubWebHosts()
  })

  const spend = createSpendService({
    runs,
    providers: () => providers.list(),
    settings: () => settings.get(),
    getFactory: async (id) => { const f = await getFactory(id); return f ? withModels(f) : null },
    firstUsableProvider: async () => {
      for (const candidate of await providers.list()) if (await registry.isUsable(candidate)) return candidate.id
      return undefined
    }
  })

  const devices = new DeviceManager({
    browser: createBrowserDriver(),
    android: createAndroidDriver(),
    ios: createIosDriver(),
    ...Object.fromEntries((options.deviceDrivers ?? []).map((driver) => [driver.kind, driver]))
  })

  const appRuns = new AppRunManager({ devices, publish: (status) => host.publishAppRunStatus?.(status) })

  const killSwitch = new KillSwitch()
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
    ...(host.forgeloopMcp ? { forgeloopMcp: host.forgeloopMcp } : {}),
    getFactory: async (id) => { const f = await getFactory(id); return f ? withModels(f) : null },
    resolveProvider: (selector, factory) => registry.resolve(selector, factory),
    buildFiles: async (factory) => {
      const projectPath = factory.context.projectPath
      if (!projectPath) throw new AppError('This factory uses {{files}} but has no project folder. Choose one in Setup → Project.', 'config')
      return (await buildProjectContext(projectPath, factory.context, (await settings.get()).contextIgnore)).text
    },
    buildDiff: (factory) => buildDiffBlock(factory.context.projectPath),
    buildItem: (origin) => integrations.itemText(origin),
    resolveOrigin: async (ref) => (await integrations.resolveOrigin(ref)).origin,
    assertDailyLimits: (factory, override, providerTierModels) => spend.assertCanStart(factory, override, providerTierModels),
    appProviderTierModels: async () => (await settings.get()).providerTierModels,
    appDailyLimits: async () => runDailyLimits(await settings.get(), await providers.list()),
    appAutonomy: async () => (await settings.get()).autonomy,
    autonomy: { paused: () => killSwitch.paused, runChecks: (commands, cwd, signal) => runChecks(commands, { cwd, signal }) },
    resolveSkills: (factory, names) => skills.resolveForRun(factory, names),
    pullRequests: integrations.pullRequests,
    judge: { noul: (input) => integrations.judge.noul(input) },
    prepareWorkspace: (input) => prepareWorkspace(input),
    runCommand,
    devices,
    buildMemory: async (factory) =>
      buildMemoryBlock(await memory.list(), factory.id, (await settings.get()).memoryBudgetChars),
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
    publish
  })

  ci = createCiService({
    settings: () => settings.get(),
    secrets,
    watchFile: data('ci-watches.json'),
    getRun: (id) => runs.get(id),
    appendEvent: async (id, event) => publish(await runs.append(id, event)),
    startRun: (startOptions, trigger) => manager.start(startOptions, trigger),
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
  const setFactoryArchived = async (factory: Factory, archived: boolean): Promise<Factory> => {
    const next: Factory = { ...factory, updatedAt: Date.now() }
    if (archived) next.archivedAt = Date.now()
    else delete next.archivedAt
    return factories.save(next)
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

  const requireFactory = async (id: string): Promise<Factory> => {
    const factory = await getFactory(id)
    if (!factory) throw new AppError('Factory not found.', 'not-found')
    return factory
  }

  /** A factory placed in a project: the project decides the folder and the files, whatever the template chose (ADR-0046). */
  const inProject = (factory: Factory, projectId: string): Factory => ({ ...factory, projectId })

  /** A new factory made by the app (a copy, a template, an import) never clashes: its name gets a suffix when the project has it (ADR-0047). */
  const withFreeName = async (factory: Factory): Promise<Factory> => ({
    ...factory,
    name: uniqueFactoryName(factory.name, await factories.list(), factory.projectId, factory.id)
  })

  const requireProject = async (projectId: string | undefined): Promise<Project> => {
    const project = projectId ? await projects.get(projectId) : null
    if (!project) throw new AppError('Choose a project for this factory.', 'invalid')
    return project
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

  const blankFactory = (name: string): Factory =>
    FactorySchema.parse({ id: newId('fac'), name, createdAt: Date.now(), updatedAt: Date.now() })

  const fromTemplate = (
    template: FactoryTemplate,
    name?: string,
    extra: { skills?: Factory['skills']; known?: ReadonlySet<string> } = {}
  ): Factory => {
    const now = Date.now()
    // A provider chosen for a kind or tier may have been removed since the template was saved.
    const keepKnown = <T extends Record<string, { providerId?: string | undefined; model?: string | undefined } | undefined>>(map: T | undefined): T | undefined => {
      if (!map) return undefined
      const entries = Object.entries(map).filter(([, choice]) => !choice?.providerId || !extra.known || extra.known.has(choice.providerId))
      return entries.length > 0 ? (Object.fromEntries(entries) as T) : undefined
    }
    return FactorySchema.parse({
      id: newId('fac'),
      name: name ?? template.name,
      description: template.description,
      templateId: template.id,
      inputHint: template.inputHint,
      context: template.context,
      steps: stripAfterOpenAutoFix(scrubStepProviders(structuredClone(template.steps), extra.known)),
      skills: extra.skills,
      modelStrategy: template.modelStrategy,
      modelPreset: template.modelPreset,
      tierModels: keepKnown(template.tierModels),
      createdAt: now,
      updatedAt: now
    })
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

  return {
    async init() {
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
      if (startTimer) clearTimeout(startTimer)
      scheduler.stop()
      ciService.stop()
      updates.stop()
      manager.cancelAll()
      void acpEndpoint?.close()
      void appRuns.stopAll() // the dev servers it started end with it; the stop signal goes out before this returns
      void devices.releaseAll() // best effort: devices Forgeloop booted should not outlive the app
    },

    app: {
      async info(): Promise<AppInfo> {
        return { version: host.appVersion, platform: host.platform, secretBackend: await secrets.backend(), dataDir: host.dataDir }
      },
      async resetAll() {
        // Never under a run in flight: it would lose its history half way, and its command or model call keeps going.
        if (manager.listActive().length > 0) throw new AppError('A run is still active. Stop it or wait for it to finish, then try again.', 'invalid')
        // Nothing may write into the folder while it is emptied, and everything cached in memory is dropped by the restart.
        if (startTimer) clearTimeout(startTimer)
        scheduler.stop()
        ciService.stop()
        updates.stop()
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
        return suggestAppRun((await requireProject(projectId)).path)
      },
      async start(projectId) {
        const project = await requireProject(projectId)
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
      async save(factory) {
        const existing = await factories.get(factory.id)
        // A factory belongs to a project from its first save, and never moves (ADR-0046): moving is a copy.
        const project = await requireProject(factory.projectId)
        if (existing?.projectId && existing.projectId !== project.id) throw new AppError('A factory stays in its project. Copy it to use it in another one.', 'invalid')
        // Names are unique within a project. A factory that already has a clashing name keeps it until it is renamed (ADR-0047).
        const name = factory.name.trim()
        if (name === '') throw new AppError('A factory needs a name.', 'invalid')
        if (name !== existing?.name && isFactoryNameTaken(name, await factories.list(), project.id, factory.id)) {
          throw new AppError(`A factory named "${name}" already exists in this project.`, 'invalid')
        }
        const stored = await factories.save(toStoredFactory({ ...factory, name, projectId: project.id, createdAt: existing?.createdAt ?? factory.createdAt, updatedAt: Date.now() }))
        return effective(stored)
      },
      async delete(id, options) {
        await removeFactory(id, options?.runs ?? 'archive')
      },
      async archive(id, archived) {
        const stored = await factories.get(id)
        if (!stored) throw new AppError('Factory not found.', 'not-found')
        return effective(await setFactoryArchived(stored, archived))
      },
      async duplicate(id, projectId) {
        const source = await factories.get(id)
        if (!source) throw new AppError('Factory not found.', 'not-found')
        // Omitted means the same project; a copy into another project is the only way a factory changes project (ADR-0046).
        const target = await requireProject(projectId ?? source.projectId)
        const now = Date.now()
        const base: Factory = { ...structuredClone(source), id: newId('fac'), name: `${source.name} (copy)`, pinned: false, createdAt: now, updatedAt: now }
        delete base.archivedAt
        return effective(await factories.save(toStoredFactory(await withFreeName(inProject(base, target.id)))))
      },
      async createFromTemplate(templateId, name, projectId) {
        // What the user chose to start new factories with fills what the template leaves open (ADR-0042).
        const current = await settings.get()
        const all = current.factoryDefaults
        const project = await requireProject(projectId)
        // The project decides the files and where a run works, so the app-wide defaults for those do not apply in it.
        const defaults = all ? { ...all, context: undefined, workspace: undefined } : all
        const create = async (factory: Factory): Promise<Factory> =>
          effective(await factories.save(toStoredFactory(await withFreeName(inProject(applyFactoryDefaults(factory, defaults, current.savedPresets), project.id)))))
        // A shipped template the user edited is replaced by their copy (ADR-0045).
        const replacement = (await templates.list()).find((t) => t.replaces === templateId)
        const shipped = replacement ? undefined : TEMPLATES.find((t) => t.id === templateId)
        if (shipped) return create(fromTemplate(shipped, name))
        const mine = replacement ?? (await templates.get(templateId))
        if (!mine) throw new AppError('Template not found.', 'not-found')
        // A provider chosen on a step may have been removed since the template was saved.
        const known = new Set((await providers.list()).map((p) => p.id))
        return create(fromTemplate(viewCustomTemplate(mine), name, { skills: mine.skills, known }))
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
        const project = await requireProject(projectId)
        const source = await host.chooseOpenFile()
        if (!source) return null
        const text = await host.readTextFile(source)
        const known = new Set((await providers.list()).map((p) => p.id))
        return effective(await factories.save(toStoredFactory(await withFreeName(inProject(importFactory(text, { knownProviderIds: known, keepAutonomy: (await settings.get()).acceptImportedAutonomy }), project.id)))))
      },
      async importFromText(json, projectId) {
        const project = await requireProject(projectId)
        const known = new Set((await providers.list()).map((p) => p.id))
        return effective(await factories.save(toStoredFactory(await withFreeName(inProject(importFactory(json, { knownProviderIds: known, keepAutonomy: (await settings.get()).acceptImportedAutonomy }), project.id)))))
      },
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
        const known = new Set((await providers.list()).map((p) => p.id))
        const imported = importFactory(text, { knownProviderIds: known, keepAutonomy: (await settings.get()).acceptImportedAutonomy })
        const project = await projectForFolder(projectPath)
        return effective(await factories.save(toStoredFactory(await withFreeName(inProject(imported, project.id)))))
      }
    },

    projects: {
      list: () => projects.list(),
      get: (id) => projects.get(id),
      async save(project) {
        if (!isAbsolute(project.path)) throw new AppError('A project needs the full path of its folder.', 'invalid')
        const existing = await projects.get(project.id)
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
          if (factory.projectId === id) await setFactoryArchived(factory, archived)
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
      async list() {
        const mine = await templates.list()
        const replaced = new Set(mine.map((t) => t.replaces).filter((id): id is string => !!id))
        return [...TEMPLATES.filter((t) => !replaced.has(t.id)), ...mine.map(viewCustomTemplate)]
      },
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
        if (existing) return viewCustomTemplate(await templates.save({ ...built, id: existing.id, createdAt: existing.createdAt, ...(existing.replaces ? { replaces: existing.replaces } : {}) }))
        if (!TEMPLATES.some((t) => t.id === target.id)) throw new AppError('Template not found.', 'not-found')
        // A shipped template: your edited copy takes its place in the gallery; an earlier copy is updated, not duplicated.
        const earlier = mine.find((t) => t.replaces === target.id)
        return viewCustomTemplate(await templates.save({ ...built, id: earlier?.id ?? built.id, createdAt: earlier?.createdAt ?? built.createdAt, replaces: target.id }))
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
      resume: (runId) => manager.resume(runId),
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
        const result = await writeArtifact(run.factory.context.projectPath, trusted)
        await runs.append(runId, { type: 'artifact.applied', file: result.file, bytes: result.bytes })
        return { file: result.file, created: result.created }
      }
    },

    planner: {
      async breakdown(request: BreakdownRequest) {
        if (!request.goal.trim()) throw new AppError('Describe the goal first.', 'invalid')
        const shell = blankFactory('planner')
        const resolved = await registry.resolve({ providerId: request.providerId, model: request.model }, shell)
        let overview = ''
        if (request.projectPath) {
          overview = (
            await buildProjectContext(request.projectPath, { include: [], exclude: [], maxBytes: 8000, includeTree: true }, (await settings.get()).contextIgnore)
          ).text
        }
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 120_000)
        try {
          return await breakdownGoal(resolved.provider, request.goal, resolved.model, overview, controller.signal)
        } finally {
          clearTimeout(timer)
        }
      },
      async proposeSetup(input: ProposeSetupRequest) {
        const parsed = ProposeSetupRequestSchema.safeParse(input)
        if (!parsed.success) throw new AppError('Write the task first: it has to be text of a reasonable length.', 'invalid')
        const request = parsed.data
        const resolved = await registry.resolve({ providerId: request.providerId, model: request.model }, blankFactory('planner'))
        let overview = ''
        if (request.projectPath) {
          overview = (
            await buildProjectContext(request.projectPath, { include: [], exclude: [], maxBytes: 8000, includeTree: true }, (await settings.get()).contextIgnore)
          ).text
        }
        // Only the names of skills that could be used are offered to the model: never their text, never the user's own unless allowed.
        const listing = await skills.list({ projectPath: request.projectPath, allowUserSkills: false }).catch(() => undefined)
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 120_000)
        try {
          const names = listing?.skills.map((s) => s.name) ?? []
          const proposal = await proposeSetupFromTask(resolved.provider, request.task, resolved.model, overview, names, controller.signal)
          // With TypeSafe on for the planner, its yes/no judgments choose the skills; any failure keeps the model's list (ADR-0067).
          if (await integrations.assist.available()) {
            try {
              return { ...proposal, skills: await suggestSkillsJudged(integrations.assist, request.task, names, controller.signal) }
            } catch {
              return proposal
            }
          }
          return proposal
        } finally {
          clearTimeout(timer)
        }
      },
      async suggestTiers(input: TierSuggestionRequest) {
        const parsed = TierSuggestionRequestSchema.safeParse(input)
        if (!parsed.success) throw new AppError('Those steps cannot be rated: the request is not valid.', 'invalid')
        const request = parsed.data
        const resolved = await registry.resolve({ providerId: request.providerId, model: request.model }, blankFactory('planner'))
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 120_000)
        try {
          // With TypeSafe on for the planner, each step is rated with a Score; steps it cannot rate, or any failure, use the model.
          if (await integrations.assist.available()) {
            try {
              const judged = await suggestStepTiersJudged(integrations.assist, request, controller.signal)
              const rated = new Set(judged.map((j) => j.id))
              const rest = request.steps.filter((s) => !rated.has(s.id))
              if (rest.length === 0) return judged
              const more = await suggestStepTiers(resolved.provider, { ...request, steps: rest }, resolved.model, controller.signal).catch(() => [])
              return [...judged, ...more]
            } catch {
              /* fall back to the model below */
            }
          }
          return await suggestStepTiers(resolved.provider, request, resolved.model, controller.signal)
        } finally {
          clearTimeout(timer)
        }
      }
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
      forecast: (options) => spend.forecast(options)
    },

    integrations: { ...integrations.api, ...ciService.api },
    skills: {
      list: (query) => skills.list(query),
      preview: (ref, query) => skills.preview(ref, query),
      trust: (ref, sha256, query) => skills.trust(ref, sha256, query),
      untrust: (ref, query) => skills.untrust(ref, query),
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
      set: async (patch) => {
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
}

/** Run exports contain prompts and outputs but never credentials; drop the project path to avoid leaking local layout. */
function redactRun(run: Run): Run {
  return { ...run, factory: { ...run.factory, context: { ...run.factory.context, projectPath: undefined } } }
}
