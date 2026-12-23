import { factoryWithPreset } from '@shared/compare-helpers'
import type { ApprovalDecision, StartRunOptions } from '@shared/api'
import type { Artifact, Factory, PullRequestOutcome, PullRequestPlan, ProviderTierModels, Run, RunDailyLimits, RunEvent, RunSummary, RunTrigger, RunWorkspace, Settings, Step, StepRun, WorkOrigin } from '@shared/domain'
import { appPlatformsOf, describeTarget, deviceActionsOf, estimateTokens, newId } from '@shared/domain-helpers'
import { trimTrailingSlashes } from '@shared/paths'
import { branchNameFor, itemLabel } from '@shared/workspace-helpers'
import { parseQuestions } from '@shared/questions'
import type { ResolvedSkill } from '@shared/skills'
import { AppError } from '@core/errors'
import { assistedPolicy } from '@shared/autonomy-helpers'
import { RunManager, type RunManagerDeps } from '@core/engine/run-manager'
import type { ModelSelector, ResolvedProvider, WorkspaceKit } from '@core/engine/engine'
import { MemoryRunStore } from '@core/store/memory-run-store'
import { searchRuns } from '@core/run-search'
import type { AppRunProvider, WebBrowser, WebHandle } from '@core/app-run/types'
import type { DeviceActions, DeviceHandle, DeviceProvider } from '@core/devices/types'
import type { Chunk, GenerateRequest, ModelProvider } from '@core/providers/types'
import { mockAppRun } from './mockAppRun'
import { askingOutput, commandResult, extractArtifacts, generateOutput, mockJudged, reportingOutput } from './mockRunner'

/**
 * The run engine of the UI preview (`dev:ui`) is the real one: `RunManager` and `executeRun`, on an in-memory store, with the
 * outside world replaced here by pretend adapters: a scripted model, shell, devices, dev server and pull requests (ADR-0102).
 * Only the text and the pauses below are made up; gates, retries, loops, budgets, resume, events and `run.json` are the app's own.
 */

/** A 1×1 PNG: what a pretend screenshot holds. */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
/** The mock prompts are tiny; scale token counts so costs and budgets look like real runs. */
const TOKEN_SCALE = 12

export interface MockRunsDeps {
  /** The factory as stored now (with its project's folder and settings applied). */
  getFactory(id: string): Factory | null
  settings(): Settings
  providerName(id: string | undefined): string | undefined
  /** The provider and model a step would use, as the app's own resolver picks them (`resolveStepModel`). */
  pickProvider(selector: ModelSelector, factory: Factory): Pick<ResolvedProvider, 'providerId' | 'providerName' | 'model' | 'source' | 'pricing'>
  skills(names: readonly string[], allowUser: boolean): ResolvedSkill[]
  memoryText(factoryId: string): string
  /** The failure ledger's hook (ADR-0118): called when a run has finished. */
  onRunFinished?(run: Run): Promise<void> | void
  itemText(origin: WorkOrigin | undefined): string
  resolveOrigin(ref: NonNullable<StartRunOptions['origin']>): Promise<WorkOrigin>
  providerTierModels(): ProviderTierModels | undefined
  dailyLimits(): RunDailyLimits | undefined
  /** After a pull request opens: follow its checks when the app-wide switches allow it (ADR-0039). */
  followChecks(ref: { repo: string; number: number }, autoFix: boolean, factoryId: string): Promise<{ autoFix: boolean; factoryId: string } | undefined>
  assertDailyLimits?(factory: Factory, override: { providerId?: string; model?: string }, tiers?: ProviderTierModels): Promise<void>
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve()
      return
    }
    const timer = window.setTimeout(done, ms)
    function done(): void {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    function onAbort(): void {
      window.clearTimeout(timer)
      done()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

function flatten(steps: readonly Step[]): Step[] {
  return steps.flatMap((s) => [s, ...flatten(s.steps ?? [])])
}

/** The run an engine call belongs to, found from what the host is given: the newest active run of that factory whose task the prompt carries. */
function newest<T extends { startedAt: number }>(items: T[]): T | undefined {
  return items.sort((a, b) => b.startedAt - a.startedAt)[0]
}

/** Long on purpose: what matters in it is at the far end. */
const LONG_COMMAND = `docker run --rm --volume "$PWD":/workspace --workdir /workspace ${Array.from({ length: 24 }, (_, i) => `--env SERVICE_${i + 1}_URL=http://localhost:${4100 + i}`).join(' ')} node:22 sh -c "npm ci && npm test && rm -rf ./build ./coverage"`

export class MockRuns {
  readonly store = new MemoryRunStore()
  readonly manager: RunManager
  private readonly listeners = new Set<(event: RunEvent) => void>()
  /** Seeding: no pauses, gates answered at once, and the seeded run is not asked for command access. */
  private fast = false
  private readonly calls = new Map<string, number>()
  private readonly failed = new Set<string>()
  private readonly asked = new Set<string>()
  private readonly settledAnswers = new Map<string, string[]>()

  constructor(private readonly deps: MockRunsDeps) {
    this.manager = new RunManager(this.managerDeps())
  }

  onEvent(listener: (event: RunEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /* ------------------------------ the host ------------------------------ */

  private activeRuns(): RunSummary[] {
    return this.manager.listActive()
  }

  private runFor(factory: Factory, prompt = ''): RunSummary | undefined {
    const mine = this.activeRuns().filter((r) => r.factoryId === factory.id)
    return mine.find((r) => r.input.trim() !== '' && prompt.includes(r.input.trim().slice(0, 60))) ?? newest(mine) ?? newest(this.activeRuns())
  }

  private count(key: string): number {
    const n = this.calls.get(key) ?? 0
    this.calls.set(key, n + 1)
    return n
  }

  private providerFor(selector: ModelSelector, factory: Factory): ModelProvider {
    const self = this
    return {
      id: 'mock',
      name: 'Mock model',
      async *generate(req: GenerateRequest): AsyncGenerator<Chunk> {
        const run = self.runFor(factory, req.prompt)
        const input = run?.input ?? ''
        const candidates = flatten(factory.steps).filter((s) => !selector.kind || s.kind === selector.kind)
        const literal = (s: Step): string => s.prompt.split('{{')[0]?.trim().slice(0, 40) ?? ''
        const step = candidates.find((s) => literal(s) !== '' && req.prompt.includes(literal(s))) ?? candidates[0] ?? flatten(factory.steps)[0]
        if (!step) return
        const feedback = /Reviewer feedback on the previous attempt:\n([\s\S]*?)\n\nPrevious attempt:/.exec(req.prompt)?.[1]?.trim() ?? ''
        const key = `${run?.id ?? 'none'}:${step.id}`
        const iteration = self.count(key) + 1
        if (!self.fast) await sleep(500, req.signal)
        if (!self.fast && factory.commandAccess && factory.commandAccess.level !== 'edits' && req.onPermission && run && !self.asked.has(run.id)) {
          const text = 'git push origin HEAD'
          if (factory.commandAccess.ask.some((prefix) => text === prefix || text.startsWith(`${prefix} `))) {
            self.asked.add(run.id)
            await req.onPermission({ tool: 'Bash', text })
          }
        }
        // A task that says "long command" shows the longest question an agent can ask: every word of it must be readable (ADR-0177).
        if (!self.fast && /long command/i.test(input) && req.onPermission && run && !self.asked.has(run.id)) {
          self.asked.add(run.id)
          await req.onPermission({ tool: 'Bash', text: LONG_COMMAND })
        }
        const asking = step.askQuestions === true && step.kind !== 'command' && step.kind !== 'device' && step.kind !== 'quality' && step.kind !== 'pull-request'
        const reporting = step.reportFollowUps === true && step.kind !== 'command' && step.kind !== 'device' && step.kind !== 'quality' && step.kind !== 'pull-request'
        const topicInput = input
        // A task that says "wrong base" shows the Autopilot stop (ADR-0138): the implement step reports where the code is, once.
        const wrongBase = step.reportsBase === true && iteration === 1 && /wrong base/i.test(topicInput)
        const usual = wrongBase
          ? 'The navbar this task changes is not on this branch: it only exists on `feature/new-navbar`.\n\n```base-check\n{"branch": "feature/new-navbar", "missing": ["src/components/Navbar.tsx"]}\n```'
          : reportingOutput(generateOutput(step, topicInput, iteration, feedback), step, topicInput, reporting)
        const rounds = asking ? Math.max(0, (self.calls.get(`${key}:ask`) ?? 0)) : 0
        const text = asking && rounds < 3 ? askingOutput(step, topicInput, rounds, self.settledAnswers.get(key) ?? [], usual) : usual
        if (asking && rounds < 3 && parseQuestions(text).length > 0) self.calls.set(`${key}:ask`, rounds + 1)
        const fails = !self.failed.has(topicInput) && /\bfail(s|ed|ure)?\b/i.test(topicInput) && step.kind === 'generate' && !feedback
        const limit = fails ? Math.floor(text.length * 0.4) : text.length
        for (let i = 0; i < limit; ) {
          if (req.signal?.aborted) return
          const size = self.fast ? limit : 6 + ((i * 7) % 18)
          const chunk = text.slice(i, Math.min(limit, i + size))
          i += chunk.length
          yield { type: 'text', text: chunk }
          if (!self.fast) await sleep(22 + ((i * 11) % 30), req.signal)
        }
        if (fails) {
          self.failed.add(topicInput)
          throw new AppError('Provider returned 529: overloaded_error. Try again in a moment.', 'overloaded')
        }
        yield { type: 'usage', usage: { inputTokens: estimateTokens(req.prompt) * TOKEN_SCALE, outputTokens: estimateTokens(text) * TOKEN_SCALE } }
      }
    }
  }

  private devices(): DeviceProvider {
    const fast = (): boolean => this.fast
    return {
      async acquire(target, { signal }): Promise<DeviceHandle> {
        if (!fast()) await sleep(500, signal)
        const act = async (ms: number, outcome?: { ok: boolean; detail?: string }) => {
          if (!fast()) await sleep(ms, signal)
          return outcome ?? { ok: true }
        }
        const actions: DeviceActions = {
          uninstall: () => act(300, { ok: true, detail: 'It was not installed.' }),
          install: () => act(300),
          clearData: () => act(300),
          launch: () => act(300),
          openUrl: () => act(300),
          screenshot: async () => ({ ...(await act(300)), png: PNG as never })
        }
        return {
          device: { kind: target.kind, id: `${target.kind}:mock`, label: describeTarget(target), bootedByForgeloop: true, reused: false, bootMs: 6200 },
          env: {},
          pathDirs: [],
          actions,
          release: async () => undefined
        }
      },
      async releaseRun() {
        return []
      }
    }
  }

  private appRuns(): AppRunProvider {
    const fast = (): boolean => this.fast
    return {
      async startWeb(input): Promise<WebHandle> {
        if (!fast()) await sleep(500, input.signal)
        // A server left running stays up after the run, and the project's Run app button shows it.
        if (input.config.keep === 'until-stopped' && input.owner.kind === 'run') mockAppRun.leaveRunning(input.projectId, input.config.url, input.owner.runId)
        return { url: input.config.url, reused: false, startMs: 400, readyMs: 2100, keep: input.config.keep, release: async () => undefined }
      },
      async releaseRun() {
        return undefined
      }
    }
  }

  private webBrowser(): WebBrowser {
    const fast = (): boolean => this.fast
    return {
      open: async () => undefined,
      capture: async (_url, delayMs, signal) => {
        if (!fast()) await sleep(300 + delayMs / 10, signal)
        return PNG
      }
    }
  }

  private pullRequestPlan(run: Run, step: Step, title: string, body: string): PullRequestPlan {
    const config = step.pullRequest
    const origin = run.origin?.ref
    const name = run.input.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'feature'
    const head = config?.branch?.trim() || run.workspace?.branch || branchNameFor(run.factory.workspace?.branchPattern, { factory: run.factoryName, run: run.id, item: itemLabel(run.origin) })
    return {
      repo: origin?.source === 'github' ? origin.repo : 'acme/api',
      head,
      base: config?.base?.trim() || run.workspace?.base || 'main',
      title: title.replace(/\s+/g, ' ').trim().slice(0, 256) || run.factoryName,
      body: `${body.trim()}\n\n_Opened by Forgeloop · run ${run.id}_`,
      draft: config?.draft !== false,
      files: config?.branch ? [] : [{ path: `src/lib/${name}.ts`, code: '??' }, { path: 'src/index.ts', code: ' M' }],
      commit: !config?.branch,
      createBranch: !config?.branch && !run.workspace,
      ...(config?.branch ? { commitsAhead: 2 } : {}),
      digest: 'mock'
    }
  }

  private managerDeps(): RunManagerDeps {
    const d = this.deps
    return {
      clampAutonomy: assistedPolicy,
      runs: this.store,
      getFactory: async (id) => d.getFactory(id),
      resolveProvider: async (selector, factory) => {
        return { provider: this.providerFor(selector, factory), ...d.pickProvider(selector, factory) }
      },
      buildFiles: async () => '',
      buildVault: async () => 'Notes from the Obsidian vault "Notes" (mock):\n### File: Tasks/Write the release notes.md\nKeep it to five bullets.',
      buildDiff: async () => 'diff --git a/src/index.ts b/src/index.ts\n@@ -1,3 +1,4 @@ (mock working tree diff)',
      buildItem: async (origin) => d.itemText(origin),
      buildMemory: async (factory) => d.memoryText(factory.id),
      resolveOrigin: (ref) => d.resolveOrigin(ref),
      resolveSkills: async (factory, names) => d.skills(names, factory.allowUserSkills === true),
      runCommand: async (command, options) => {
        const run = newest(this.activeRuns())
        const first = (this.calls.get(`cmd:${run?.id}`) ?? 0) === 0
        this.calls.set(`cmd:${run?.id}`, (this.calls.get(`cmd:${run?.id}`) ?? 0) + 1)
        if (!this.fast) await sleep(700, options.signal)
        const hasLoop = run ? flatten(d.getFactory(run.factoryId)?.steps ?? []).some((s) => s.kind === 'loop') : false
        const result = commandResult(command, run?.input ?? '', hasLoop ? (first ? 1 : 2) : undefined)
        options.onData?.(result.text)
        return { exitCode: result.code, output: result.text, timedOut: false }
      },
      remember: async () => newId('mem'),
      devices: this.devices(),
      appRuns: this.appRuns(),
      webBrowser: this.webBrowser(),
      pullRequests: {
        prepare: async ({ run, step, title, body }) => this.pullRequestPlan(run, step, title, body),
        open: async ({ run, step, plan, signal }): Promise<PullRequestOutcome> => {
          if (!this.fast) await sleep(600, signal)
          const number = 100 + (run.id.length * 7 + plan.head.length * 13) % 800
          const url = `https://github.com/${plan.repo}/pull/${number}`
          const sha = run.id.replace(/\W/g, '').slice(-7).padEnd(7, '0')
          const after = step?.pullRequest?.afterOpen
          const followed = after?.follow ? await d.followChecks({ repo: plan.repo, number }, after.autoFix === true, after.fixFactoryId?.trim() || run.factoryId).catch(() => undefined) : undefined
          return {
            ...(plan.commit ? { commit: { sha, files: plan.files.map((f) => f.path), message: plan.title } } : {}),
            push: { remote: 'origin', branch: plan.head, repo: plan.repo, sha: sha.padEnd(40, '0') },
            result: { number, url, existing: false },
            ...(followed ? { followed } : {})
          }
        }
      },
      judge: { noul: async ({ question, text }) => mockJudged(question, text).probability },
      workspace: this.workspace(),
      appProviderTierModels: async () => d.providerTierModels(),
      appDailyLimits: async () => (this.fast ? undefined : d.dailyLimits()),
      appForEach: async () => d.settings().forEach,
      ...(d.assertDailyLimits ? { assertDailyLimits: (factory, override, tiers) => (this.fast ? Promise.resolve() : (d.assertDailyLimits as NonNullable<typeof d.assertDailyLimits>)(factory, override, tiers)) } : {}),
      // The preview has no git: every run with a project folder says it started from one fixed, clean commit (ADR-0148).
      readBase: async () => (this.fast ? undefined : { commit: 'c0ffee0'.padEnd(40, '0'), dirty: false }),
      prepareWorkspaceAt: async ({ factory, runId }): Promise<RunWorkspace> => {
        const sourcePath = factory.context.projectPath ?? '/mock'
        const branch = `compare/${runId}`
        return { mode: 'worktree', sourcePath, path: `${trimTrailingSlashes(factory.workspace?.worktreeRoot ?? '/mock/worktrees')}/${branch.replace(/\//g, '-')}`, branch }
      },
      withPreset: async (factory, preset) => {
        const s = d.settings()
        const next = factoryWithPreset(factory, preset, s.savedPresets, s.builtInPresetModels)
        if (!next) throw new AppError('That model preset does not exist.', 'not-found')
        return next
      },
      prepareWorkspace: async ({ factory, runId, origin }): Promise<RunWorkspace | undefined> => {
        if (this.fast) return undefined // the demo history needs no branches
        if (!factory.workspace || factory.workspace.mode === 'folder') return undefined
        const config = { ...factory.workspace, mode: factory.workspace.mode }
        const sourcePath = factory.context.projectPath
        if (!sourcePath) throw new AppError('This factory works on its own branch, so it needs a project folder. Set it on the project.', 'config')
        if (config.mode === 'worktree' && !config.worktreeRoot?.trim()) throw new AppError('This factory works in a worktree, so it needs a folder for it. Set it on the project.', 'config')
        const branch = branchNameFor(config.branchPattern, { factory: factory.name, run: runId, item: itemLabel(origin) })
        return { mode: config.mode, sourcePath, path: config.mode === 'worktree' ? `${trimTrailingSlashes(config.worktreeRoot ?? '')}/${branch.replace(/\//g, '-')}` : sourcePath, branch, base: 'main' }
      },
      maxRunsKept: async () => 0,
      ...(d.onRunFinished ? { onRunFinished: d.onRunFinished } : {}),
      publish: (event) => {
        if (this.fast) this.answerForSeed(event)
        this.listeners.forEach((l) => l(structuredClone(event)))
      }
    }
  }

  /** There are no project files to stage: a device step that needs none gets an empty answer, and anything else is refused. */
  private workspace(): WorkspaceKit {
    return {
      overlay: () => {
        throw new AppError('The UI preview has no staged files.', 'invalid')
      },
      terminals: () => {
        throw new AppError('The UI preview has no terminals.', 'invalid')
      },
      writeArtifact: async () => {
        throw new AppError('The UI preview writes no files.', 'invalid')
      },
      argvOf: () => {
        throw new AppError('The UI preview has no terminals.', 'invalid')
      },
      resolveDevicePaths: async (config) => {
        const paths: { install?: string; container?: string; gradlew?: string } = {}
        if (config.install) paths.install = config.install.path
        if (config.platform === 'android' && config.test?.android) paths.gradlew = 'gradlew'
        if (config.platform === 'ios' && config.test?.ios) paths.container = config.test.ios.container
        return paths
      }
    }
  }

  /** Seeding only: answer every gate and question as they come. */
  private answerForSeed(event: RunEvent): void {
    if (event.type !== 'approval.requested') return
    const step = event.step
    const decision: ApprovalDecision = step.questions
      ? { action: 'answer', answers: step.questions.map((q) => ({ id: q.id, option: q.recommended ?? 0 })) }
      : step.choices?.[0]
        ? { action: 'approve', choice: step.choices[0].value }
        : { action: 'approve' }
    // The event is published just before the run starts waiting, so the answer may have to try again.
    const answer = (triesLeft: number): void => {
      try {
        this.manager.resolveApproval(event.runId, event.step.path, decision)
      } catch {
        if (triesLeft > 0) setTimeout(() => answer(triesLeft - 1), 0)
      }
    }
    answer(50)
  }

  /* ----------------------------- the facade ----------------------------- */

  /** Runs a factory to its end with no pauses and every gate answered, then dates it `startedAt` (the demo history). */
  async seed(factoryId: string, input: string, startedAt: number, options: { trigger?: RunTrigger; archivedAt?: number } = {}): Promise<string | undefined> {
    this.fast = true
    try {
      const { runId } = await this.manager.start({ factoryId, input }, options.trigger ?? 'manual')
      await this.manager.wait(runId)
      const run = await this.store.get(runId)
      if (!run) return undefined
      const shift = startedAt - run.startedAt
      run.startedAt += shift
      if (run.finishedAt) run.finishedAt += shift
      if (options.archivedAt) run.archivedAt = options.archivedAt
      await this.store.save(run)
      return runId
    } catch (error) {
      console.warn('[mock] could not seed a demo run', error)
      return undefined
    } finally {
      this.fast = false
    }
  }

  /* What the preview reads without waiting: everything is in memory. */
  get(runId: string): Run | null {
    return this.store.getSync(runId)
  }

  events(runId: string): RunEvent[] {
    return this.store.eventsSync(runId)
  }

  summaries(): RunSummary[] {
    return this.store.listSync()
  }

  isActive(runId: string): boolean {
    return this.manager.isActive(runId)
  }

  setArchived(runId: string, at: number | undefined): boolean {
    return this.store.setArchivedSync(runId, at)
  }

  delete(runId: string): void {
    if (!this.store.getSync(runId)) throw new AppError('Run not found.', 'not-found')
    this.store.deleteSync(runId)
  }

  start(options: StartRunOptions, trigger: RunTrigger = 'manual'): Promise<{ runId: string }> {
    return this.manager.start(options, trigger)
  }

  resume(runId: string): Promise<{ runId: string }> {
    return this.manager.resume(runId)
  }

  rerun(runId: string): Promise<{ runId: string }> {
    return this.manager.rerun(runId)
  }

  compare(runId: string, options: { preset: string; acceptDirty?: boolean }): Promise<{ runId: string }> {
    return this.manager.compare(runId, options)
  }

  cancel(runId: string): void {
    this.manager.cancel(runId)
  }

  resolveApproval(runId: string, path: string, decision: ApprovalDecision): void {
    this.manager.resolveApproval(runId, path, decision)
  }

  dismissFollowUp(runId: string, followUpId: string): Promise<void> {
    return this.manager.dismissFollowUp(runId, followUpId)
  }

  search(query: string, limit?: number) {
    return searchRuns(this.store, query, limit)
  }

  artifacts(runId: string, path: string, exists: (file: string) => boolean): Artifact[] {
    const step = this.store.getSync(runId)?.stepRuns.find((s) => s.path === path)
    return step ? extractArtifacts(runId, step, exists) : []
  }

  /** Something that happened to a finished run's files (applied, committed, published): written like the app does, to the trail and out to the screen. */
  private async note(runId: string | undefined, event: Parameters<MemoryRunStore['append']>[1]): Promise<void> {
    if (!runId || !this.store.getSync(runId)) return
    const full = await this.store.append(runId, event)
    this.listeners.forEach((l) => l(structuredClone(full)))
  }

  recordApplied(runId: string, file: string, bytes: number): Promise<void> {
    return this.note(runId, { type: 'artifact.applied', file, bytes })
  }

  recordPublished(runId: string, destination: string, url: string | undefined, bytes: number, path: string): Promise<void> {
    return this.note(runId, { type: 'integration.published', destination, ...(url ? { url } : {}), bytes, path })
  }

  recordCommitted(runId: string | undefined, sha: string, files: string[], message: string): Promise<void> {
    return this.note(runId, { type: 'git.committed', sha, files, message })
  }
}
