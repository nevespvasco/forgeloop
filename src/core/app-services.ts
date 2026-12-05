import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { BreakdownRequest, FactoryApi, RunListFilter, TierSuggestionRequest } from '@shared/api'
import { applyFactoryDefaults } from '@shared/factory-defaults-helpers'
import { touchRecentProject } from '@shared/recent-projects-helpers'
import {
  FactorySchema,
  IntegrationsSettingsSchema,
  newId,
  type AppInfo,
  CustomTemplatePatchSchema,
  type Factory,
  type FactoryTemplate,
  type ProviderConfig,
  type Run,
  type RunEvent,
  type UpdateStatus
} from '@shared/domain'
import { AppError } from './errors'
import { artifactsFromOutput, writeArtifact } from './artifacts'
import { suggestCommands } from './context/command-suggestions'
import { buildProjectContext, searchProjectFiles, listTree } from './context/project-context'
import { runDoctor } from './doctor'
import { createCiService, type CiService } from './integrations/ci-service'
import { createIntegrationService, normalizeIntegrationSettings } from './integrations/service'
import { RunManager } from './engine/run-manager'
import { createAndroidDriver } from './devices/android'
import { createBrowserDriver } from './devices/browser'
import { createIosDriver } from './devices/ios'
import { deviceChecks } from './devices/checks'
import { DeviceManager } from './devices/manager'
import type { DeviceDriver } from './devices/types'
import { runCommand } from './exec'
import { buildDiffBlock, gitBranches, gitCommit, gitCreateBranch, gitDiff, gitFetch, gitPull, gitStatus, gitVersion } from './git'
import { prepareWorkspace } from './workspace'
import { buildMemoryBlock } from './memory'
import { TierSuggestionRequestSchema, breakdownGoal, suggestStepTiers } from './planner'
import { exportFactory, importFactory, scrubStepProviders, stripAfterOpenAutoFix } from './portability'
import { listProjectFlows, readFlowText, writeProjectFlow } from './project-flows'
import { readProjectFile } from './project-files'
import { clearExecutableCache } from './providers/executable'
import type { BridgeLauncher } from './providers/approval-bridge/server'
import { ProviderRegistry } from './providers/registry'
import { searchRuns } from './run-search'
import { createSkillService, type SkillServiceDeps } from './skills/service'
import { Scheduler } from './scheduler'
import { createSpendService } from './spend'
import { FileSecretStore, type Cipher } from './store/secrets'
import { FactoryStore, MemoryStore, ProviderStore, RunStore, SettingsStore, TemplateStore } from './store/stores'
import { TEMPLATES } from './templates'
import { customTemplateFromFactory, viewCustomTemplate } from './templates/custom'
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
  /** Electron's self-updater (ADR-0038). Without it the app reports that this copy cannot update itself. */
  updater?: HostUpdater
  /** Push the app's update status to the UI. */
  publishUpdateStatus?(status: UpdateStatus): void
}

/** The service layer behind `window.factory`. Pure Node; fully testable without Electron. */
export type AppServices = Omit<FactoryApi, 'onRunEvent' | 'onMenuCommand' | 'onUpdateStatus'> & {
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
  const data = (...p: string[]) => join(host.dataDir, ...p)
  const factories = new FactoryStore(data('factories'))
  const templates = new TemplateStore(data('templates'))
  const providers = new ProviderStore(data('providers.json'))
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
    appendEvent: async (id, event) => host.publish(await runs.append(id, event)),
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
    getFactory: (id) => factories.get(id),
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

  const manager = new RunManager({
    runs,
    getFactory: (id) => factories.get(id),
    resolveProvider: (selector, factory) => registry.resolve(selector, factory),
    buildFiles: async (factory) => {
      const projectPath = factory.context.projectPath
      if (!projectPath) throw new AppError('This factory uses {{files}} but has no project folder. Choose one in Setup → Project.', 'config')
      return (await buildProjectContext(projectPath, factory.context, (await settings.get()).contextIgnore)).text
    },
    buildDiff: (factory) => buildDiffBlock(factory.context.projectPath),
    buildItem: (origin) => integrations.itemText(origin),
    resolveOrigin: async (ref) => (await integrations.resolveOrigin(ref)).origin,
    assertDailyLimits: (factory, override, kindModels, tierModels) => spend.assertCanStart(factory, override, kindModels, tierModels),
    appKindModels: async () => (await settings.get()).kindModels,
    appTierModels: async () => (await settings.get()).tierModels,
    resolveSkills: (factory, names) => skills.resolveForRun(factory, names),
    pullRequests: integrations.pullRequests,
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
    publish: (event) => host.publish(event)
  })

  ci = createCiService({
    settings: () => settings.get(),
    secrets,
    watchFile: data('ci-watches.json'),
    getRun: (id) => runs.get(id),
    appendEvent: async (id, event) => host.publish(await runs.append(id, event)),
    startRun: (startOptions, trigger) => manager.start(startOptions, trigger),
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
    listFactories: () => factories.list(),
    start: (options, trigger) => manager.start(options, trigger),
    isRunActive: (runId) => manager.isActive(runId),
    getSettings: () => settings.get(),
    lastScheduledRun: async (factoryId) => {
      const last = (await runs.list()).find((r) => r.factoryId === factoryId && r.trigger === 'schedule')
      return last ? { id: last.id, startedAt: last.startedAt } : undefined
    }
  })

  const requireFactory = async (id: string): Promise<Factory> => {
    const factory = await factories.get(id)
    if (!factory) throw new AppError('Factory not found.', 'not-found')
    return factory
  }

  const blankFactory = (name: string): Factory =>
    FactorySchema.parse({ id: newId('fac'), name, createdAt: Date.now(), updatedAt: Date.now() })

  const fromTemplate = (
    template: FactoryTemplate,
    name?: string,
    extra: { skills?: Factory['skills']; known?: ReadonlySet<string> } = {}
  ): Factory => {
    const now = Date.now()
    return FactorySchema.parse({
      id: newId('fac'),
      name: name ?? template.name,
      description: template.description,
      templateId: template.id,
      inputHint: template.inputHint,
      context: template.context,
      steps: stripAfterOpenAutoFix(scrubStepProviders(structuredClone(template.steps), extra.known)),
      skills: extra.skills,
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

  return {
    async init() {
      await manager.recoverInterrupted()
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
      void devices.releaseAll() // best effort: devices Forgeloop booted should not outlive the app
    },

    app: {
      async info(): Promise<AppInfo> {
        return { version: host.appVersion, platform: host.platform, secretBackend: await secrets.backend(), dataDir: host.dataDir }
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

    devices: {
      list: () => devices.list()
    },

    factories: {
      list: () => factories.list(),
      get: (id) => factories.get(id),
      async save(factory) {
        const existing = await factories.get(factory.id)
        const saved = await factories.save({ ...factory, createdAt: existing?.createdAt ?? factory.createdAt, updatedAt: Date.now() })
        const folder = saved.context.projectPath
        if (folder && folder !== existing?.context.projectPath) {
          await settings.set({ recentProjects: touchRecentProject((await settings.get()).recentProjects, folder, Date.now()) })
        }
        return saved
      },
      async delete(id) {
        await factories.delete(id)
        await memory.deleteScope(id)
      },
      async duplicate(id) {
        const source = await requireFactory(id)
        const now = Date.now()
        return factories.save({ ...structuredClone(source), id: newId('fac'), name: `${source.name} (copy)`, pinned: false, createdAt: now, updatedAt: now })
      },
      async createFromTemplate(templateId, name) {
        // What the user chose to start new factories with fills what the template leaves open (ADR-0042).
        const defaults = (await settings.get()).factoryDefaults
        const shipped = TEMPLATES.find((t) => t.id === templateId)
        if (shipped) return factories.save(applyFactoryDefaults(fromTemplate(shipped, name), defaults))
        const mine = await templates.get(templateId)
        if (!mine) throw new AppError('Template not found.', 'not-found')
        // A provider chosen on a step may have been removed since the template was saved.
        const known = new Set((await providers.list()).map((p) => p.id))
        return factories.save(applyFactoryDefaults(fromTemplate(viewCustomTemplate(mine), name, { skills: mine.skills, known }), defaults))
      },
      async exportToFile(id) {
        const factory = await requireFactory(id)
        const target = await host.chooseSavePath(`${factory.name.replace(/[^\w.-]+/g, '-').toLowerCase()}.factory.json`)
        if (!target) return null
        await host.writeTextFile(target, exportFactory(factory))
        return target
      },
      async exportToText(id) {
        return exportFactory(await requireFactory(id))
      },
      async importFromFile() {
        const source = await host.chooseOpenFile()
        if (!source) return null
        const text = await host.readTextFile(source)
        const known = new Set((await providers.list()).map((p) => p.id))
        return factories.save(importFactory(text, { knownProviderIds: known }))
      },
      async importFromText(json) {
        const known = new Set((await providers.list()).map((p) => p.id))
        return factories.save(importFactory(json, { knownProviderIds: known }))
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
        const imported = importFactory(text, { knownProviderIds: known })
        return factories.save({ ...imported, context: { ...imported.context, projectPath } })
      }
    },

    templates: {
      list: async () => [...TEMPLATES, ...(await templates.list()).map(viewCustomTemplate)],
      async saveFromFactory(factoryId, details) {
        const patch = CustomTemplatePatchSchema.safeParse(details ?? {})
        if (!patch.success) throw new AppError('Those template details are not valid.', 'invalid', { cause: patch.error })
        const source = await requireFactory(factoryId)
        return viewCustomTemplate(await templates.save(customTemplateFromFactory(source, patch.data)))
      },
      async update(id, details) {
        const patch = CustomTemplatePatchSchema.safeParse(details)
        if (!patch.success) throw new AppError('Those template details are not valid.', 'invalid', { cause: patch.error })
        const existing = await templates.get(id)
        if (!existing) throw new AppError('Template not found. Only templates you saved can be edited.', 'not-found')
        return viewCustomTemplate(await templates.save({ ...existing, ...patch.data, updatedAt: Date.now() }))
      },
      delete: (id) => templates.delete(id)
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
        const filtered = all.filter(
          (r) =>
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
        return artifactsFromOutput(runId, path, step.output, run.factory.context.projectPath)
      },
      async applyArtifact(runId, artifact) {
        const run = await runs.get(runId)
        if (!run) throw new AppError('Run not found.', 'not-found')
        // Trust only what the run recorded, never the content sent back from the UI.
        const trusted = (await artifactsFromOutput(runId, artifact.path, run.stepRuns.find((s) => s.path === artifact.path)?.output ?? '', undefined)).find(
          (a) => a.file === artifact.file
        )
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
      async suggestTiers(input: TierSuggestionRequest) {
        const parsed = TierSuggestionRequestSchema.safeParse(input)
        if (!parsed.success) throw new AppError('Those steps cannot be rated: the request is not valid.', 'invalid')
        const request = parsed.data
        const resolved = await registry.resolve({ providerId: request.providerId, model: request.model }, blankFactory('planner'))
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 120_000)
        try {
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
      set: async (patch) =>
        settings.set(
          patch.integrations
            ? { ...patch, integrations: normalizeIntegrationSettings(IntegrationsSettingsSchema.parse(patch.integrations)) }
            : patch
        )
    }
  }
}

/** Run exports contain prompts and outputs but never credentials; drop the project path to avoid leaking local layout. */
function redactRun(run: Run): Run {
  return { ...run, factory: { ...run.factory, context: { ...run.factory.context, projectPath: undefined } } }
}
