import { forEachEnabled } from '@shared/for-each'
import type { ApprovalDecision, StartRunOptions } from '@shared/api'
import type { ApprovalGateKind, AutonomyPolicy, Factory, ModelChoice, ProviderTierModels, Run, RunDailyLimits, RunEvent, RunSummary, RunTrigger, RunWorkspace, Settings, StepRun, WorkOrigin } from '@shared/domain'
import type { AppRunProvider, WebBrowser } from '../app-run/types'
import type { DeviceProvider } from '../devices/types'
import { AppError } from '../errors'
import { parseQuestionAnswers, resolveAnswers } from '@shared/questions'
import { followUpBlocker, followUpsOf, patchFollowUp, type FollowUp } from '@shared/follow-ups'
import type { RunVerification } from '@shared/verification'
import { withCurrentModelChoice } from '@shared/project-helpers'
import type { DistributiveOmit, RunStorePort } from '../store/run-store-port'
import { summarizeRun } from '@shared/run-summary'
import { cleanSteer, STEER_MAX_QUEUED } from '@shared/steer'
import { createRun, executeRun, type EngineEvent, type EngineHost, type ResolvedProvider } from './engine'

export interface RunManagerDeps {
  runs: RunStorePort
  /** Starts Forgeloop's own MCP server for ACP agents (ADR-0056). Absent where there is none (the UI preview). */
  agentTools?: EngineHost['agentTools']
  /** Whether a folder a run worked in still exists, so a resume can refuse a run whose workspace is gone. Absent: assumed to. */
  workspaceExists?: (path: string) => Promise<boolean>
  getFactory(id: string): Promise<Factory | null>
  resolveProvider: EngineHost['resolveProvider']
  buildFiles: EngineHost['buildFiles']
  buildVault?: EngineHost['buildVault']
  buildDiff: EngineHost['buildDiff']
  /** The paths the run changed in its folder so far (ADR-0085). */
  changedPaths?: EngineHost['changedPaths']
  /** A stamp of each changed file, so the last verification round reruns only what a fix touched (ADR-0155). */
  changeStamps?: EngineHost['changeStamps']
  changedSpecs?: EngineHost['changedSpecs']
  /** Puts back the files a task may not change, before a verification suite looks at the project (ADR-0126). */
  guardChanges?: EngineHost['guardChanges']
  buildItem: EngineHost['buildItem']
  /** Fetches the GitHub / Notion item a new run is about (validates the ref, checks the integration is on). */
  resolveOrigin(ref: NonNullable<StartRunOptions['origin']>): Promise<WorkOrigin>
  /** The providers' tier tables (Settings → Models), frozen on every new run (ADR-0051). */
  appProviderTierModels?(): Promise<ProviderTierModels | undefined>
  /** The daily limits as they are now, frozen on every run that starts, resumes included (ADR-0058). */
  appDailyLimits?(): Promise<RunDailyLimits | undefined>
  /** The app's default autonomy policy (Settings), used by a factory that sets none; frozen on every new run (ADR-0052). */
  appAutonomy?(): Promise<AutonomyPolicy | undefined>
  /** The assisted app puts a policy back to asking before a run freezes it (ADR-0110). Unset in the autonomous edition. */
  clampAutonomy?(policy: AutonomyPolicy): AutonomyPolicy
  /** Settings' for-each switch and caps (ADR-0072), frozen on every new run with this factory's own choice applied. */
  appForEach?(): Promise<Settings['forEach'] | undefined>
  /** The kill switch and the checks runner the policy needs (ADR-0052). */
  autonomy?: EngineHost['autonomy']
  /** Staged files and terminals for agents, made on this machine (ADR-0054). */
  workspace?: EngineHost['workspace']
  /**
   * Daily limits start guard (ADR-0017, ADR-0028): throws when a limit the run would draw on is already reached.
   * Gets the factory, the run's provider / model override and the tier tables the run will freeze.
   */
  assertDailyLimits?(factory: Factory, override: ModelChoice, providerTierModels?: ProviderTierModels): Promise<void>
  runCommand: EngineHost['runCommand']
  /** Browsers, emulators and simulators for command steps with a device target. Absent = such steps fail with a clear message. */
  devices?: DeviceProvider
  /** Starts and tracks the dev servers of "Run the app" steps; a run's own servers are stopped when it ends (ADR-0065). */
  appRuns?: AppRunProvider
  /** Opens a step's address in the browser and takes its screenshot. */
  webBrowser?: WebBrowser
  buildMemory: EngineHost['buildMemory']
  resolveSkills?: EngineHost['resolveSkills']
  /** Opens pull requests for pull-request steps (ADR-0033). */
  pullRequests?: EngineHost['pullRequests']
  /** The local code quality server for quality steps (ADR-0137). */
  quality?: EngineHost['quality']
  /** TypeSafe's yes/no answers for judged conditions (ADR-0066). */
  judge?: EngineHost['judge']
  /** Where a provider's own report of its limits goes (ADR-0069). */
  quota?: EngineHost['quota']
  /**
   * Makes the branch or worktree a factory asks for (`factory.workspace`), before the run exists. Throws when it
   * cannot, so a run never starts in the wrong folder. Returns undefined when the factory works in its project folder.
   */
  prepareWorkspace?(input: { factory: Factory; runId: string; origin?: WorkOrigin }): Promise<RunWorkspace | undefined>
  /** The commit a folder is at and whether it has uncommitted changes (ADR-0148). Undefined outside a repository. */
  readBase?(path: string): Promise<{ commit: string; dirty: boolean } | undefined>
  /** A new worktree at `commit`, for a comparison run (ADR-0148). */
  prepareWorkspaceAt?(input: { factory: Factory; runId: string; commit: string }): Promise<RunWorkspace>
  /** The factory with another model preset's levels and models (ADR-0148). Refuses a preset that does not exist. */
  withPreset?(factory: Factory, preset: string): Promise<Factory>
  remember: EngineHost['remember']
  applyProposals?: EngineHost['applyProposals']
  maxRunsKept(): Promise<number>
  /** Called once a run has finished and its last event is persisted (the failure ledger, ADR-0118). Failures are ignored. */
  onRunFinished?(run: Run): Promise<void> | void
  /** Called for every event after it has been persisted (UI push channel). */
  publish(event: RunEvent): void
}

interface ActiveRun {
  run: Run
  controller: AbortController
  pending: Map<string, { gate: ApprovalGateKind; resolve: (d: ApprovalDecision) => void }>
  chain: Promise<unknown>
  done: Promise<Run>
  /** What a person said to the task and no step has read yet. */
  steer: string[]
}

/** What a new run takes from the app and never from the UI: the folder and checks of an earlier run, and what a person wrote before it started. */
interface StartInherit {
  workspace?: RunWorkspace
  verification?: RunVerification
  steer?: string[]
}

const cleanMessages = (messages: readonly string[]): string[] => messages.map(cleanSteer).filter((m): m is string => m !== undefined)

/** What a person wrote to a run and no step that succeeded had read, oldest first, from the run's own audit trail. */
function unreadMessages(events: readonly RunEvent[], steps: readonly StepRun[]): string[] {
  const waiting: string[] = []
  for (const event of events) {
    if (event.type !== 'run.steer') continue
    if (event.state === 'queued') waiting.push(event.text)
    else if (steps.some((s) => s.path === event.path && s.status === 'succeeded')) {
      const at = waiting.indexOf(event.text)
      if (at !== -1) waiting.splice(at, 1)
    }
  }
  return waiting
}

/** Owns in-flight runs: lifecycle, human approvals, cancellation, persistence and the audit trail. */
export class RunManager {
  private readonly active = new Map<string, ActiveRun>()
  /** Starts in progress, by idempotency key, so two simultaneous calls cannot both create a run. */
  private readonly starting = new Map<string, Promise<{ runId: string }>>()
  /** Follow-ups a run is being started from right now, so two presses cannot start two runs from one (ADR-0084). */
  private readonly claimedFollowUps = new Set<string>()
  /** Changes to the follow-ups of runs, one at a time: a finished run's file is read, changed and written back. */
  private followUpChanges: Promise<unknown> = Promise.resolve()

  constructor(private readonly deps: RunManagerDeps) {}

  /** Mark runs left "running" by a crash or quit as failed, so history never lies. */
  async recoverInterrupted(): Promise<void> {
    for (const summary of await this.deps.runs.list()) {
      if (summary.status !== 'running' && summary.status !== 'awaiting-approval') continue
      const run = await this.deps.runs.get(summary.id)
      // The summary can be one save behind run.json after a crash: trust the full run before failing it.
      if (!run || (run.status !== 'running' && run.status !== 'awaiting-approval')) continue
      run.status = 'failed'
      run.error = 'Interrupted: the app closed while this run was in progress.'
      run.finishedAt = Date.now()
      for (const step of run.stepRuns)
        if (step.status === 'running' || step.status === 'awaiting-approval') step.status = 'failed'
      await this.deps.runs.save(run)
      await this.deps.runs.append(run.id, { type: 'run.finished', status: 'failed', error: run.error, usage: run.usage })
    }
  }

  async start(options: StartRunOptions, trigger: RunTrigger = 'manual', inherit?: StartInherit): Promise<{ runId: string }> {
    const requestId = options.requestId?.trim()
    if (requestId !== undefined && !/^[\w.:#/@-]{1,100}$/.test(requestId))
      throw new AppError('The request id may only contain letters, digits and . _ : # / @ - (max 100 characters).', 'invalid')
    if (!requestId) return this.startNew(options, trigger, undefined, inherit)

    const inFlight = this.starting.get(requestId)
    if (inFlight) return inFlight
    const attempt = (async () => {
      const existing = (await this.deps.runs.list()).find((r) => r.requestId === requestId)
      if (existing) return { runId: existing.id }
      return this.startNew(options, trigger, requestId, inherit)
    })()
    this.starting.set(requestId, attempt)
    try {
      return await attempt
    } finally {
      this.starting.delete(requestId)
    }
  }

  private async startNew(options: StartRunOptions, trigger: RunTrigger, requestId: string | undefined, inherit?: StartInherit): Promise<{ runId: string }> {
    const factory = await this.deps.getFactory(options.factoryId)
    if (!factory) throw new AppError('Factory not found.', 'not-found')
    if (factory.archivedAt) throw new AppError('Restore this factory before running it.', 'invalid')
    if (!options.input.trim()) throw new AppError('Describe the task before running.', 'invalid')
    const override = { providerId: options.providerId, model: options.model }
    const providerTierModels = await this.deps.appProviderTierModels?.()
    await this.deps.assertDailyLimits?.(factory, override, providerTierModels)
    const origin = options.origin ? await this.deps.resolveOrigin(options.origin) : undefined
    const autonomy = factory.autonomy ?? (await this.deps.appAutonomy?.())
    const extra = { trigger, origin, requestId, providerTierModels, autonomy, ...(inherit?.workspace ? { workspace: inherit.workspace } : {}), ...(inherit?.verification ? { verification: inherit.verification } : {}), ...(inherit?.steer ? { steer: cleanMessages(inherit.steer) } : {}) }
    const ref = options.followUpOf
    if (!ref) return this.launch(factory, options.input, override, extra)

    // A run started from a follow-up (ADR-0084): the follow-up is read from the stored run, never from what the UI says it holds.
    const key = `${ref.runId}:${ref.followUpId}`
    if (this.claimedFollowUps.has(key)) throw new AppError('A run is already being started from this follow-up.', 'invalid')
    this.claimedFollowUps.add(key)
    try {
      const { run: source } = await this.openFollowUp(ref)
      if (source.factory.projectId !== factory.projectId) throw new AppError('That follow-up belongs to another project. Choose a factory of the same project.', 'invalid')
      const started = await this.launch(factory, options.input, override, { ...extra, followUpOf: { runId: ref.runId, followUpId: ref.followUpId } })
      // The link is also on the new run, so a failure to mark the source leaves nothing lost.
      await this.markFollowUp(ref, { startedRunId: started.runId }, { type: 'follow-up.started', followUpId: ref.followUpId, startedRunId: started.runId }).catch(() => undefined)
      return started
    } finally {
      this.claimedFollowUps.delete(key)
    }
  }

  /** The follow-up and its run, when a person can still act on it. */
  private async openFollowUp(ref: { runId: string; followUpId: string }): Promise<{ run: Run; followUp: FollowUp }> {
    const run = this.active.get(ref.runId)?.run ?? (await this.deps.runs.get(ref.runId))
    if (!run) throw new AppError('Run not found.', 'not-found')
    const followUp = followUpsOf(run).find((f) => f.id === ref.followUpId)
    const blocked = followUpBlocker(followUp)
    if (blocked || !followUp) throw new AppError(blocked?.message ?? 'That follow-up is not on this run.', blocked?.code ?? 'not-found')
    return { run, followUp }
  }

  /** Changes one follow-up of a run, keeps it on the run and writes the event that says so. */
  private markFollowUp(ref: { runId: string; followUpId: string }, change: Partial<FollowUp>, event: DistributiveOmit<RunEvent, 'seq' | 'ts' | 'runId'>): Promise<void> {
    const task = this.followUpChanges.then(async () => {
      const patch = (run: Run): void => {
        // The engine holds its own step objects while the run is active, so each one is changed in place: only its list is swapped.
        for (const step of run.stepRuns) {
          const [changed] = patchFollowUp([step], ref.followUpId, change)
          if (changed && changed !== step) step.followUps = changed.followUps
        }
      }
      const active = this.active.get(ref.runId)
      if (active) {
        patch(active.run)
        await this.deps.runs.save(active.run)
        await this.record(active, event)
        return
      }
      const run = await this.deps.runs.get(ref.runId)
      if (!run) throw new AppError('Run not found.', 'not-found')
      patch(run)
      await this.deps.runs.save(run)
      this.deps.publish(await this.deps.runs.append(ref.runId, event))
    })
    this.followUpChanges = task.catch(() => undefined)
    return task
  }

  /** A person set a follow-up aside. It stays on the run and in its audit trail; only a follow-up nobody acted on can be dismissed. */
  async dismissFollowUp(runId: string, followUpId: string): Promise<void> {
    const ref = { runId, followUpId }
    const run = this.active.get(runId)?.run ?? (await this.deps.runs.get(runId))
    if (!run) throw new AppError('Run not found.', 'not-found')
    if (followUpsOf(run).find((f) => f.id === followUpId)?.dismissedAt) return // twice is the same as once
    await this.openFollowUp(ref)
    await this.markFollowUp(ref, { dismissedAt: Date.now() }, { type: 'follow-up.dismissed', followUpId })
  }

  async rerun(runId: string): Promise<{ runId: string }> {
    const previous = await this.deps.runs.get(runId)
    if (!previous) throw new AppError('Run not found.', 'not-found')
    await this.deps.assertDailyLimits?.(previous.factory, {}, previous.providerTierModels)
    // The old run's branch or worktree is not reused: start again from the folder the user chose and make a new one.
    const factory = structuredClone(previous.factory)
    if (previous.workspace) factory.context.projectPath = previous.workspace.sourcePath
    return this.launch(factory, previous.input, {}, { trigger: 'rerun', origin: previous.origin, providerTierModels: previous.providerTierModels, autonomy: previous.autonomy })
  }

  /**
   * New run from a failed or cancelled one: same factory snapshot and input, the old run's
   * succeeded top-level steps reused as-is, execution continuing at the first unfinished step.
   * (A loop goes on at its first unfinished round with its full number of rounds again, a group runs only the children that did not
   * finish, ADR-0113; a step that stopped after its questions were answered goes on from those answers. Model choices are read again, ADR-0074.)
   */
  /**
   * Resume where the failing step is told what to change (ADR-0119). The step goes on through the path a reviewer's rejection takes:
   * the text arrives as `{{feedback}}` (or the standard feedback block), single-pass, so it is data and never a template.
   */
  async resumeWithFeedback(runId: string, fix: { stepPath: string; feedback: string }): Promise<{ runId: string }> {
    return this.resume(runId, fix)
  }

  async resume(runId: string, fix?: { stepPath: string; feedback: string }, options: { steer?: string[] } = {}): Promise<{ runId: string }> {
    const previous = await this.deps.runs.get(runId)
    if (!previous) throw new AppError('Run not found.', 'not-found')
    if (this.active.has(runId) || (previous.status !== 'failed' && previous.status !== 'cancelled'))
      throw new AppError('Only a failed or cancelled run can be resumed.', 'invalid')
    // The model choice is read again, so a run that stopped on an exhausted account can go on with another provider or strategy (ADR-0074).
    const factory = withCurrentModelChoice(previous.factory, await this.deps.getFactory(previous.factory.id))
    const providerTierModels = (await this.deps.appProviderTierModels?.()) ?? previous.providerTierModels
    await this.deps.assertDailyLimits?.(factory, {}, providerTierModels)
    if (previous.workspace) {
      const usable = this.deps.workspaceExists ? await this.deps.workspaceExists(previous.workspace.path) : true
      if (!usable) throw new AppError(`This run worked in ${previous.workspace.path}, which no longer exists, so it cannot be resumed. Run it again instead.`, 'invalid')
    }
    // A message the stopped run had and no finished step read goes on with the new one: the step that would have used it runs again (ADR-0129).
    const unread = previous.trigger === 'autopilot' ? unreadMessages(await this.deps.runs.events(previous.id).catch(() => []), previous.stepRuns) : []
    return this.launch(factory, previous.input, {}, {
      // An autopilot run stays one: its gates answer by the policy, its edits are written, and the edition hears when it ends (ADR-0113).
      trigger: previous.trigger === 'autopilot' ? 'autopilot' : 'resume', resumedFrom: previous.id, steer: [...unread, ...cleanMessages(options.steer ?? [])].slice(-STEER_MAX_QUEUED), seed: fix ? seedWithFeedback(previous.stepRuns, fix) : previous.stepRuns, origin: previous.origin, providerTierModels, autonomy: previous.autonomy,
      // What the task needed to be checked was chosen by a finished step, so the copied step cannot choose it again.
      ...(previous.verification ? { verification: previous.verification } : {}),
      ...(previous.workspace ? { workspace: previous.workspace } : {}),
      ...(previous.baseCommit ? { base: { commit: previous.baseCommit, dirty: previous.baseDirty === true } } : {})
    })
  }

  /**
   * The same task, the factory as it is now with another model preset, in a new worktree at the commit the run started from
   * (ADR-0148). A normal manual run: the same daily limits, gates and policy as any other.
   */
  async compare(runId: string, options: { preset: string; acceptDirty?: boolean }): Promise<{ runId: string }> {
    if (typeof options !== 'object' || options === null || typeof options.preset !== 'string' || !/^[\w-]{1,80}$/.test(options.preset))
      throw new AppError('Choose a model preset to compare with.', 'invalid')
    const previous = await this.deps.runs.get(runId)
    if (!previous) throw new AppError('Run not found.', 'not-found')
    if (this.active.has(runId) || previous.status === 'running' || previous.status === 'awaiting-approval') throw new AppError('Wait for the run to end before comparing it.', 'invalid')
    if (!this.deps.withPreset || !this.deps.prepareWorkspaceAt) throw new AppError('Comparing runs is not available here.', 'invalid')
    if (!previous.baseCommit) throw new AppError('This run did not record the commit it started from, so it cannot be repeated at the same point.', 'invalid')
    if (previous.baseDirty && options.acceptDirty !== true)
      throw new AppError('The project had changes that were not committed when this run started, so the comparison will not start from exactly the same code. Confirm to compare anyway.', 'invalid')
    const stored = await this.deps.getFactory(previous.factoryId)
    if (!stored) throw new AppError('The factory of this run no longer exists.', 'not-found')
    if (stored.archivedAt) throw new AppError('Restore this factory before running it.', 'invalid')
    const factory = await this.deps.withPreset(stored, options.preset)
    const providerTierModels = await this.deps.appProviderTierModels?.()
    await this.deps.assertDailyLimits?.(factory, {}, providerTierModels)
    const autonomy = factory.autonomy ?? (await this.deps.appAutonomy?.())
    return this.launch(factory, previous.input, {}, {
      trigger: 'manual', origin: previous.origin, providerTierModels, autonomy,
      workspaceAt: previous.baseCommit,
      base: { commit: previous.baseCommit, dirty: false },
      comparedWith: { runId: previous.id, preset: options.preset }
    })
  }

  /** Whether this run may use for-each steps, and with which caps: the factory's choice over the app default (ADR-0072). */
  private async frozenForEach(factory: Factory): Promise<Run['forEach']> {
    const app = await this.deps.appForEach?.()
    if (!forEachEnabled(factory, app ? { forEach: app } : undefined)) return undefined
    return { enabled: true, maxItems: app?.maxItems ?? 20, maxConcurrency: app?.maxConcurrency ?? 3 }
  }

  private async launch(
    factory: Factory,
    input: string,
    override: { providerId?: string; model?: string },
    extra: { trigger: RunTrigger; resumedFrom?: string; steer?: string[]; seed?: StepRun[]; origin?: WorkOrigin; requestId?: string; providerTierModels?: ProviderTierModels; autonomy?: AutonomyPolicy; workspace?: RunWorkspace; verification?: RunVerification; followUpOf?: Run['followUpOf']; base?: { commit: string; dirty: boolean }; workspaceAt?: string; comparedWith?: Run['comparedWith'] }
  ): Promise<{ runId: string }> {
    const run = createRun(factory, input, {
      trigger: extra.trigger,
      resumedFrom: extra.resumedFrom,
      origin: extra.origin,
      requestId: extra.requestId,
      providerTierModels: extra.providerTierModels,
      dailyLimits: await this.deps.appDailyLimits?.(),
      autonomy: extra.autonomy && this.deps.clampAutonomy ? this.deps.clampAutonomy(extra.autonomy) : extra.autonomy,
      forEach: await this.frozenForEach(factory),
      ...(extra.followUpOf ? { followUpOf: extra.followUpOf } : {})
    })
    // A fix run goes on with the checks the task needed (ADR-0085).
    if (extra.verification) run.verification = structuredClone(extra.verification)
    // The branch or worktree is made before anything is saved, so a failure here leaves no half-started run behind.
    let created = false
    if (extra.workspace) run.workspace = extra.workspace // resume: the folder the finished steps worked in
    else if (extra.workspaceAt && this.deps.prepareWorkspaceAt) {
      run.workspace = await this.deps.prepareWorkspaceAt({ factory: run.factory, runId: run.id, commit: extra.workspaceAt })
      created = true
    } else if (this.deps.prepareWorkspace) {
      const made = await this.deps.prepareWorkspace({ factory: run.factory, runId: run.id, origin: extra.origin })
      if (made) {
        run.workspace = made
        created = true
      }
    }
    if (run.workspace) run.factory.context.projectPath = run.workspace.path
    if (extra.comparedWith) run.comparedWith = { ...extra.comparedWith }
    // Where the code was when the run started (ADR-0148). A resumed run keeps its first run's; a failure to read it records nothing.
    const base = extra.base ?? (run.factory.context.projectPath && this.deps.readBase ? await this.deps.readBase(run.factory.context.projectPath).catch(() => undefined) : undefined)
    if (base) {
      run.baseCommit = base.commit
      if (base.dirty) run.baseDirty = true
    }
    const active: ActiveRun = {
      run,
      controller: new AbortController(),
      pending: new Map(),
      chain: Promise.resolve(),
      done: undefined as unknown as Promise<Run>,
      steer: [...(extra.steer ?? [])]
    }
    this.active.set(run.id, active)
    await this.deps.runs.save(run)
    await this.record(active, { type: 'run.started', run: structuredClone(run) })
    if (created && run.workspace)
      await this.record(active, {
        type: 'workspace.created', mode: run.workspace.mode, path: run.workspace.path, branch: run.workspace.branch,
        ...(run.workspace.base ? { base: run.workspace.base } : {})
      })
    for (const text of active.steer) await this.record(active, { type: 'run.steer', state: 'queued', text })

    const host: EngineHost = {
      resolveProvider: (selector, f) => this.deps.resolveProvider(selector, f),
      buildFiles: (f) => this.deps.buildFiles(f),
      ...(this.deps.buildVault ? { buildVault: (f: Factory) => this.deps.buildVault!(f) } : {}),
      buildDiff: (f, budget) => this.deps.buildDiff(f, budget),
      ...(this.deps.changedPaths ? { changedPaths: (f) => this.deps.changedPaths!(f) } : {}),
      ...(this.deps.changeStamps ? { changeStamps: (f) => this.deps.changeStamps!(f) } : {}),
      ...(this.deps.changedSpecs ? { changedSpecs: (f, base, planned) => this.deps.changedSpecs!(f, base, planned) } : {}),
      ...(this.deps.guardChanges ? { guardChanges: (f) => this.deps.guardChanges!(f) } : {}),
      buildItem: (o) => this.deps.buildItem(o),
      // Nobody watches an autopilot run: what its commands start may not outlive them and hold an address the next run needs (ADR-0169).
      runCommand: (command, options) => this.deps.runCommand(command, run.trigger === 'autopilot' ? { ...options, reap: true } : options),
      ...(this.deps.devices ? { devices: { acquire: (target, signal) => (this.deps.devices as DeviceProvider).acquire(target, { runId: run.id, signal }) } } : {}),
      ...(this.deps.appRuns
        ? {
            web: {
              start: (input) => (this.deps.appRuns as AppRunProvider).startWeb({ projectId: input.key, cwd: input.cwd, config: input.config, owner: { kind: 'run', runId: run.id }, signal: input.signal }),
              ...(this.deps.webBrowser ? { open: (url: string) => (this.deps.webBrowser as WebBrowser).open(url), capture: (url: string, delayMs: number, signal: AbortSignal) => (this.deps.webBrowser as WebBrowser).capture(url, delayMs, signal) } : {})
            }
          }
        : {}),
      buildMemory: (f) => this.deps.buildMemory(f),
      ...(this.deps.pullRequests ? { pullRequests: this.deps.pullRequests } : {}),
      ...(this.deps.quality ? { quality: this.deps.quality } : {}),
      ...(this.deps.judge ? { judge: this.deps.judge } : {}),
      ...(this.deps.quota ? { quota: this.deps.quota } : {}),
      ...(this.deps.autonomy ? { autonomy: this.deps.autonomy } : {}),
      ...(this.deps.workspace ? { workspace: this.deps.workspace } : {}),
      screenshots: { save: (runId, name, png) => this.deps.runs.saveScreenshot(runId, name, png), read: (runId, name) => this.deps.runs.readScreenshot(runId, name) },
      ...(this.deps.agentTools ? { agentTools: this.deps.agentTools } : {}),
      ...(this.deps.resolveSkills ? { resolveSkills: (f, names) => (this.deps.resolveSkills as NonNullable<EngineHost['resolveSkills']>)(f, names) } : {}),
      remember: (f, step: StepRun, text) => this.deps.remember(f, step, text),
      ...(this.deps.applyProposals ? { applyProposals: this.deps.applyProposals } : {}),
      requestApproval: (path, gate, signal) =>
        new Promise<ApprovalDecision>((resolve, reject) => {
          const signals = signal ? [active.controller.signal, signal] : [active.controller.signal]
          const cleanup = () => signals.forEach((s) => s.removeEventListener('abort', onAbort))
          const onAbort = () => {
            cleanup()
            active.pending.delete(path)
            reject(new AppError('Cancelled', 'cancelled'))
          }
          if (signals.some((s) => s.aborted)) return onAbort()
          signals.forEach((s) => s.addEventListener('abort', onAbort, { once: true }))
          active.pending.set(path, {
            gate,
            resolve: (decision) => {
              cleanup()
              active.pending.delete(path)
              resolve(decision)
            }
          })
        }),
      emit: (event) => this.record(active, event)
    }

    active.done = executeRun({ run, host, signal: active.controller.signal, override, seed: extra.seed, takeSteer: () => active.steer.splice(0) }).then(async (finished) => {
      // Devices the run kept (an emulator reused by a test → fix loop) go back before the final event, whatever the outcome.
      await this.releaseDevices(active)
      // `record` saves the final snapshot and leaves the active set *before* publishing `run.finished`, so
      // anyone reacting to that event (the UI, tests) reads the final run and no longer sees it as active.
      // The ledger is written before `run.finished` goes out, so whoever reacts to that event finds the failure already kept (ADR-0118).
      await Promise.resolve(this.deps.onRunFinished?.(finished)).catch(() => undefined)
      await this.record(active, { type: 'run.finished', status: finished.status, error: finished.error, usage: finished.usage })
      const keep = await this.deps.maxRunsKept()
      await this.deps.runs.prune(keep).catch(() => undefined)
      return finished
    })
    // Failures inside bookkeeping must not become unhandled rejections.
    active.done.catch(() => {
      this.active.delete(run.id)
      void this.deps.devices?.releaseRun(run.id).catch(() => undefined)
      void this.deps.appRuns?.releaseRun(run.id).catch(() => undefined)
    })
    return { runId: run.id }
  }

  private async releaseDevices(active: ActiveRun): Promise<void> {
    // The dev servers the run owned go with it; the ones the user keeps (`until-stopped`) stay.
    await this.deps.appRuns?.releaseRun(active.run.id).catch(() => undefined)
    if (!this.deps.devices) return
    const released = await this.deps.devices.releaseRun(active.run.id).catch(() => [])
    for (const device of released) await this.record(active, { type: 'device.released', ...device })
  }

  /** Resolves when the run has finished. Test helper and used by shutdown. */
  async wait(runId: string): Promise<Run | undefined> {
    return this.active.get(runId)?.done
  }

  /**
   * Tell a running task something (steering): the text waits until the next model step starts and is read there, once, as data. The
   * engine is sequential, so it never reaches a call that is already under way. Refuses a run that is not going on.
   */
  async steer(runId: string, raw: string): Promise<void> {
    const active = this.active.get(runId)
    if (!active) throw new AppError('This run is not going on, so there is nothing to write to. Resume it with a message instead.', 'invalid')
    const text = cleanSteer(raw)
    if (!text) throw new AppError('The message is empty.', 'invalid')
    active.steer.push(text)
    if (active.steer.length > STEER_MAX_QUEUED) active.steer.splice(0, active.steer.length - STEER_MAX_QUEUED)
    await this.record(active, { type: 'run.steer', state: 'queued', text })
  }

  cancel(runId: string): void {
    this.active.get(runId)?.controller.abort()
  }

  cancelAll(): void {
    for (const a of this.active.values()) a.controller.abort()
  }

  resolveApproval(runId: string, path: string, decision: ApprovalDecision): void {
    const active = this.active.get(runId)
    const pending = active?.pending.get(path)
    if (!active || !pending) throw new AppError('Nothing is waiting for approval at that step (it may already be resolved).', 'not-found')
    if (decision.action === 'answer') {
      // Answers are UI input: only for a gate that asked questions, and every one must fit a question that was asked. A wrong one leaves the gate open.
      const questions = active.run.stepRuns.find((s) => s.path === path)?.questions
      if (pending.gate !== 'after' || !questions) throw new AppError('That step is not asking questions.', 'bad-request')
      const shape = parseQuestionAnswers(decision.answers)
      if (!shape) throw new AppError('The answers are not in the expected form.', 'bad-request')
      const checked = resolveAnswers(questions, shape)
      if (!checked.ok) throw new AppError(checked.error, 'bad-request')
      return pending.resolve({ action: 'answer', answers: shape })
    }
    // A choice is UI input too (ADR-0145): an approval at a gate with choices names one that was offered; anywhere else it is dropped.
    const choices = active.run.stepRuns.find((s) => s.path === path)?.choices
    if (decision.action === 'approve') {
      if (choices && !choices.some((c) => c.value === decision.choice)) throw new AppError('Choose one of the answers offered.', 'bad-request')
      if (!choices && decision.choice !== undefined) {
        const { choice: _dropped, ...rest } = decision
        return pending.resolve(rest)
      }
    }
    pending.resolve(decision)
  }

  listActive(): RunSummary[] {
    return [...this.active.values()].map((a) => ({ ...summarizeRun(a.run), usage: { ...a.run.usage } }))
  }

  /** The project folders of the runs in flight (as frozen on each run), so a pull can refuse to change files under one. */
  activeProjectPaths(): string[] {
    return [...this.active.values()].flatMap((a) => (a.run.factory.context.projectPath ? [a.run.factory.context.projectPath] : []))
  }

  isActive(runId: string): boolean {
    return this.active.has(runId)
  }

  /** Persist + publish in order, per run, so `seq` matches delivery order. */
  private record(active: ActiveRun, event: DistributiveOmit<RunEvent, 'seq' | 'ts' | 'runId'>): Promise<void> {
    const task = active.chain.then(async () => {
      const full = await this.deps.runs.append(active.run.id, event)
      if (
        event.type === 'step.finished' ||
        event.type === 'approval.requested' ||
        event.type === 'approval.resolved' ||
        event.type === 'run.finished'
      )
        await this.deps.runs.save(active.run)
      if (event.type === 'run.finished') this.active.delete(active.run.id)
      this.deps.publish(full)
    })
    active.chain = task.catch(() => undefined)
    return task
  }
}

export type { ResolvedProvider }

/** The failed step, marked as if it had stopped after its feedback was given, so it goes on from that text (the path of ADR-0074). */
function seedWithFeedback(stepRuns: StepRun[], fix: { stepPath: string; feedback: string }): StepRun[] {
  return stepRuns.map((s) =>
    s.path === fix.stepPath && s.status === 'failed'
      ? { ...s, questionRounds: Math.max(1, s.questionRounds ?? 0), answeredReview: { feedback: fix.feedback, rejected: s.output.slice(-4_000) } }
      : s
  )
}
