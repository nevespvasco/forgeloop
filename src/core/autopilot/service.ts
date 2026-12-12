import { createHash } from 'node:crypto'
import type { AutopilotRecord, AutopilotStatus, NotionBoardInfo, NotionUser, ObsidianVaultInfo } from '@shared/autopilot'
import {
  AUTOPILOT_TASK_INPUT,
  VERIFICATION_ERROR_PREFIX,
  autopilotIssues,
  fixFactoryIdOf,
  isActiveAutopilotState,
  notionFilterProblem,
  obsidianFilterProblem,
  type NotionIntakeFilter,
  type ObsidianIntakeFilter
} from '@shared/autopilot-helpers'
import type { StartRunOptions } from '@shared/api'
import type { CiWatchView, PrRef } from '@shared/ci'
import { AutopilotConfigSchema, type AutopilotConfig, type Factory, type GithubSettings, type Project, type Run, type RunEvent, type RunTrigger, type RunWorkspace, type WorkItem, type WorkItemRef } from '@shared/domain'
import { normalizePageId, workItemKey } from '@shared/work'
import { addVerification, isVerificationCategory, newVerification, type RunVerification } from '@shared/verification'
import { AppError, errorMessage } from '../errors'
import type { AutopilotStore } from './store'

/**
 * Project autopilot (ADR-0085): reads a project's assigned tasks, starts one run per task from the project's reviewed
 * factory, follows each run to its pull request and its checks, and keeps one record per task. It decides nothing about
 * what a run may do: gates, commands, pushes and questions still go through the run's own frozen policy.
 */

export interface AutopilotDeps {
  store: AutopilotStore
  projects: { get(id: string): Promise<Project | null>; list(): Promise<Project[]>; save(project: Project): Promise<Project> }
  /** A factory as a run would see it (its project's settings applied). */
  getFactory(id: string): Promise<Factory | null>
  /** The app-wide GitHub settings as they are now: following and fixing checks must be switched on there. */
  githubSettings(): Promise<GithubSettings>
  source: {
    listUsers(): Promise<NotionUser[]>
    describeBoard(): Promise<NotionBoardInfo>
    listAssigned(filter: NotionIntakeFilter): Promise<WorkItem[]>
    /** The vault source (ADR-0102): local reads, never a write. */
    obsidian: {
      vaults(): Promise<{ enabled: boolean; ids: string[] }>
      describe(vaultId: string): Promise<ObsidianVaultInfo>
      listAssigned(filter: ObsidianIntakeFilter): Promise<WorkItem[]>
    }
  }
  /** Starts a run. `inherit` runs it in the folder of an earlier run (a fix goes on in the worktree that has the branch). */
  startRun(options: StartRunOptions, trigger: RunTrigger, inherit?: { workspace: RunWorkspace; verification?: RunVerification }): Promise<{ runId: string }>
  getRun(id: string): Promise<Run | null>
  /** The pull requests being followed, with their last known checks. */
  ciWatches(): Promise<CiWatchView[]>
  /** A fix run succeeded: apply what it proposed, commit it and push it, when the policy allows. Says what happened. */
  finishFix(run: Run): Promise<string>
  /** Tells people a task is done (Slack), when that is switched on. False when nothing was sent. */
  notify?(markdown: string): Promise<boolean>
  /** The kill switch (ADR-0052). */
  paused(): boolean
  now?(): number
  /** How often the timer looks at which projects are due, in ms. Tests only. */
  tickMs?: number
}

export interface AutopilotService {
  users(): Promise<NotionUser[]>
  board(): Promise<NotionBoardInfo>
  /** The folders, header fields and values of the project's vault, for the filter's pickers. */
  vault(projectId: string): Promise<ObsidianVaultInfo>
  status(projectId: string): Promise<AutopilotStatus>
  records(): Promise<AutopilotRecord[]>
  /** Saves the settings. Switching on needs every check to pass; switching off always works. */
  configure(projectId: string, input: unknown): Promise<AutopilotStatus>
  /** Looks for tasks now, whatever the interval says. Respects the kill switch and the one-task-at-a-time rule. */
  checkNow(projectId: string): Promise<AutopilotStatus>
  /** Forgets a finished task so the next check can take it again. */
  retry(projectId: string, ref: WorkItemRef): Promise<AutopilotStatus>
  /** A run event: how a run's pull request and end move its task along. Errors are kept, never thrown. */
  onRunEvent(event: RunEvent): void
  /** Waits for the events handled so far (tests). */
  settled(): Promise<void>
  /** Compares followed pull requests with the records: green, closed, or out of attempts. */
  reconcile(): Promise<void>
  /** The task whose pull request this is, if autopilot opened it. */
  ownerOfPr(ref: PrRef): Promise<AutopilotRecord | undefined>
  /** Starts a fix run for the pull request of `record` in the worktree its work run used. */
  startFix(record: AutopilotRecord, options: StartRunOptions): Promise<{ runId: string }>
  start(): void
  stop(): void
}

const MINUTE = 60_000

/**
 * The idempotency key of a task's run. A Notion task keeps the key it always had, so a run already in flight stays one run; any
 * other source hashes the task's identity (a note path may hold spaces or characters a key cannot).
 */
export function autopilotRequestId(projectId: string, ref: WorkItemRef): string {
  const task = ref.source === 'notion' ? normalizePageId(ref.pageId) : createHash('sha256').update(workItemKey(ref)).digest('hex').slice(0, 32)
  return `autopilot:${projectId.slice(0, 40)}:${task}`
}

export function createAutopilotService(deps: AutopilotDeps): AutopilotService {
  const now = deps.now ?? Date.now
  /** When each project was last looked at, and why the last look failed. Memory only: a restart looks again. */
  const checks = new Map<string, { at: number; error?: string }>()
  let queue: Promise<unknown> = Promise.resolve()
  let timer: ReturnType<typeof setInterval> | undefined
  const sequential = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.catch(() => undefined).then(work)
    queue = next
    return next
  }

  const requireProject = async (id: string): Promise<Project> => {
    const project = await deps.projects.get(id)
    if (!project) throw new AppError('Project not found.', 'not-found')
    return project
  }

  /** What stops this configuration from running, found from the factories and the GitHub settings as they are now. */
  const issuesFor = async (project: Project, config: AutopilotConfig): Promise<string[]> => {
    const workFactory = config.factoryId ? ((await deps.getFactory(config.factoryId)) ?? undefined) : undefined
    const fixFactoryId = workFactory ? fixFactoryIdOf(workFactory) : undefined
    const fixFactory = fixFactoryId ? ((await deps.getFactory(fixFactoryId)) ?? undefined) : undefined
    const vaults = config.source === 'obsidian' ? await deps.source.obsidian.vaults() : undefined
    return autopilotIssues({
      source: config.source,
      ...(vaults ? { obsidian: { filter: config.obsidian, enabled: vaults.enabled, vaultIds: vaults.ids, projectVaultId: project.obsidianVaultId } } : {}),
      intake: config.notion, workFactory, fixFactoryId, fixFactory, projectId: project.id, github: await deps.githubSettings() })
  }

  const viewOf = (config: AutopilotConfig | undefined): AutopilotStatus['config'] => {
    const parsed = AutopilotConfigSchema.parse(config ?? {})
    return {
      enabled: parsed.enabled,
      source: parsed.source,
      ...(parsed.notion ? { notion: { ...parsed.notion, readyValues: [...parsed.notion.readyValues] } } : {}),
      ...(parsed.obsidian ? { obsidian: { ...parsed.obsidian, readyValues: [...parsed.obsidian.readyValues] } } : {}),
      ...(parsed.factoryId ? { factoryId: parsed.factoryId } : {}),
      intervalMinutes: parsed.intervalMinutes
    }
  }

  const statusOf = async (project: Project): Promise<AutopilotStatus> => {
    const config = AutopilotConfigSchema.parse(project.autopilot ?? {})
    const last = checks.get(project.id)
    // What is wrong is shown for a project that has it on or has started filling it in; a bare project shows nothing.
    const issues = config.enabled || config.factoryId || config.notion || config.obsidian ? await issuesFor(project, config) : []
    return {
      config: viewOf(config),
      issues,
      records: await deps.store.list(project.id),
      paused: deps.paused(),
      ...(last ? { lastCheckAt: last.at } : {}),
      ...(config.enabled && last ? { nextCheckAt: last.at + config.intervalMinutes * MINUTE } : {}),
      ...(last?.error ? { lastError: last.error } : {})
    }
  }

  /** One look at one project: take the next ready task, if the project has no task in progress. */
  const checkProject = async (project: Project, manual: boolean): Promise<void> => {
    const config = AutopilotConfigSchema.parse(project.autopilot ?? {})
    if (!config.enabled) return
    if (deps.paused()) {
      checks.set(project.id, { at: now(), error: 'Autonomy is paused, so no task was started.' })
      return
    }
    checks.set(project.id, { at: now() })
    try {
      // The factories may have changed since autopilot was switched on: look again before anything starts.
      const issues = await issuesFor(project, config)
      if (issues.length > 0) {
        checks.set(project.id, { at: now(), error: `Autopilot cannot run: ${issues[0]}` })
        return
      }
      let items: WorkItem[]
      if (config.source === 'obsidian') {
        const filter = config.obsidian as ObsidianIntakeFilter
        const problem = obsidianFilterProblem(filter)
        if (problem) throw new AppError(problem, 'config')
        items = await deps.source.obsidian.listAssigned(filter)
      } else {
        const filter = config.notion as NotionIntakeFilter
        const problem = notionFilterProblem(filter)
        if (problem) throw new AppError(problem, 'config')
        items = await deps.source.listAssigned(filter)
      }
      // Oldest edit first: the task that has waited longest goes first.
      for (const item of [...items].sort((a, b) => a.updatedAt - b.updatedAt)) {
        const claim = await deps.store.claim({ projectId: project.id, ref: item.ref, title: item.title })
        if (claim.outcome === 'exists') continue
        if (claim.outcome === 'busy') break
        const requestId = autopilotRequestId(project.id, item.ref)
        try {
          const { runId } = await deps.startRun({ factoryId: config.factoryId as string, input: AUTOPILOT_TASK_INPUT, origin: item.ref, requestId }, 'autopilot')
          await deps.store.update(project.id, item.ref, { runId })
        } catch (error) {
          await deps.store.update(project.id, item.ref, { state: 'failed', reason: `Could not start the run: ${errorMessage(error)}`.slice(0, 500) })
        }
        break // one task at a time per project
      }
    } catch (error) {
      checks.set(project.id, { at: now(), error: errorMessage(error).slice(0, 300) })
      if (manual) throw error
    }
  }

  const tick = async (): Promise<void> => {
    if (deps.paused()) return
    for (const project of await deps.projects.list()) {
      if (project.archivedAt) continue
      const config = AutopilotConfigSchema.safeParse(project.autopilot ?? {})
      if (!config.success || !config.data.enabled) continue
      const last = checks.get(project.id)
      if (last && now() - last.at < config.data.intervalMinutes * MINUTE) continue
      await sequential(() => checkProject(project, false))
    }
    await reconcile()
  }

  const prRefOf = (record: AutopilotRecord): PrRef | undefined => record.pullRequest

  async function reconcile(): Promise<void> {
    const records = (await deps.store.list()).filter((r) => isActiveAutopilotState(r.state) && prRefOf(r))
    if (records.length === 0) return
    const watches = await deps.ciWatches().catch(() => [] as CiWatchView[])
    for (const record of records) {
      const ref = prRefOf(record) as PrRef
      const view = watches.find((w) => w.watch.ref.repo.toLowerCase() === ref.repo.toLowerCase() && w.watch.ref.number === ref.number)
      const status = view?.status
      if (!view || !status) continue
      if (status.state === 'merged' || (status.state === 'open' && (status.ci === 'success' || status.ci === 'none'))) {
        if (record.fixRunId && (await deps.getRun(record.fixRunId))?.status === 'running') continue
        // A run that is still working (steps after the pull request) is not done yet.
        if (record.runId && (await deps.getRun(record.runId))?.status === 'running') continue
        const updated = await deps.store.update(record.projectId, record.ref, {
          state: 'green',
          reason: status.ci === 'none' ? 'The pull request has no checks.' : undefined
        })
        if (updated && !updated.notified && deps.notify) {
          const sent = await deps.notify(`Autopilot finished "${updated.title}": checks are green on ${ref.repo}#${ref.number}.`).catch(() => false)
          if (sent) await deps.store.update(record.projectId, record.ref, { notified: true })
        }
      } else if (status.state === 'closed') {
        await deps.store.update(record.projectId, record.ref, { state: 'failed', reason: 'The pull request was closed without being merged.' })
      } else if (
        status.state === 'open' &&
        status.ci === 'failure' &&
        view.watch.fixedShas.length >= view.watch.maxAttempts &&
        !(record.fixRunId && (await deps.getRun(record.fixRunId))?.status === 'running')
      ) {
        await deps.store.update(record.projectId, record.ref, {
          state: 'gave-up',
          reason: `The checks still fail after ${view.watch.maxAttempts} automatic fix attempt${view.watch.maxAttempts === 1 ? '' : 's'}.`
        })
      }
    }
  }

  const handleEvent = async (event: RunEvent): Promise<void> => {
    if (event.type !== 'pr.opened' && event.type !== 'run.finished' && event.type !== 'verification.planned') return
    const all = await deps.store.list()
    const record = all.find((r) => r.runId === event.runId || r.fixRunId === event.runId)
    if (!record) return
    const isFix = record.fixRunId === event.runId && record.runId !== event.runId

    if (event.type === 'verification.planned') {
      if (!isFix) await deps.store.update(record.projectId, record.ref, { categories: [...event.categories] })
      return
    }

    if (event.type === 'pr.opened') {
      if (isFix) return
      await deps.store.update(record.projectId, record.ref, { pullRequest: { repo: event.repo, number: event.number }, state: 'waiting-checks', reason: undefined })
      return
    }

    if (isFix) {
      const run = await deps.getRun(event.runId)
      if (event.status !== 'succeeded' || !run) {
        await deps.store.update(record.projectId, record.ref, { reason: `The fix run ${event.status === 'succeeded' ? 'could not be read' : event.status}.` })
        return
      }
      try {
        await deps.store.update(record.projectId, record.ref, { reason: await deps.finishFix(run) })
      } catch (error) {
        await deps.store.update(record.projectId, record.ref, { reason: `The fix was not pushed: ${errorMessage(error)}`.slice(0, 500) })
      }
      return
    }

    if (event.status === 'succeeded') {
      if (!record.pullRequest) await deps.store.update(record.projectId, record.ref, { state: 'failed', reason: 'The run finished without opening a pull request.' })
      await reconcile()
      return
    }
    const error = event.error ?? `The run ${event.status}.`
    await deps.store.update(record.projectId, record.ref, {
      state: error.startsWith(VERIFICATION_ERROR_PREFIX) ? 'not-good-enough' : 'failed',
      reason: error.slice(0, 500)
    })
  }

  return {
    users: () => deps.source.listUsers(),
    board: () => deps.source.describeBoard(),

    async vault(projectId) {
      const project = await requireProject(projectId)
      if (!project.obsidianVaultId) throw new AppError('Choose a vault for this project first.', 'invalid')
      return deps.source.obsidian.describe(project.obsidianVaultId)
    },

    async status(projectId) {
      return statusOf(await requireProject(projectId))
    },

    records: () => deps.store.list(),

    async configure(projectId, input) {
      const project = await requireProject(projectId)
      const parsed = AutopilotConfigSchema.safeParse(input)
      if (!parsed.success) throw new AppError('Those autopilot settings are not valid.', 'invalid')
      const config = parsed.data
      if (config.enabled) {
        const issues = await issuesFor(project, config)
        if (issues.length > 0) throw new AppError(`Autopilot cannot be switched on yet. ${issues.join(' ')}`, 'invalid')
      }
      const saved = await deps.projects.save({ ...project, autopilot: config, updatedAt: now() })
      // Switching it on looks at once on the next timer pass, not after a whole interval.
      if (config.enabled) checks.delete(projectId)
      return statusOf(saved)
    },

    async checkNow(projectId) {
      const project = await requireProject(projectId)
      await sequential(() => checkProject(project, true))
      await reconcile()
      return statusOf(project)
    },

    async retry(projectId, ref) {
      const project = await requireProject(projectId)
      const result = await deps.store.clear(projectId, ref)
      if (result === 'active') throw new AppError('That task is still in progress.', 'invalid')
      return statusOf(project)
    },

    onRunEvent(event) {
      if (event.type !== 'pr.opened' && event.type !== 'run.finished' && event.type !== 'verification.planned') return
      queue = queue.catch(() => undefined).then(() => handleEvent(event)).catch(() => undefined)
    },

    settled: () => queue.then(() => undefined, () => undefined),
    reconcile: () => sequential(reconcile),

    async ownerOfPr(ref) {
      return (await deps.store.list()).find(
        (r) => isActiveAutopilotState(r.state) && r.pullRequest && r.pullRequest.repo.toLowerCase() === ref.repo.toLowerCase() && r.pullRequest.number === ref.number
      )
    },

    async startFix(record, options) {
      const work = record.runId ? await deps.getRun(record.runId) : null
      if (!work?.workspace) throw new AppError('The run that opened this pull request has no worktree to continue in.', 'invalid')
      // The fix goes on with the checks the task needed, so a fix never skips the security or UI review the work had.
      const categories = record.categories.filter(isVerificationCategory)
      const { runId } = await deps.startRun(options, 'autopilot', { workspace: work.workspace, verification: addVerification(newVerification(), categories, 'rules').plan })
      await deps.store.update(record.projectId, record.ref, { fixRunId: runId, reason: 'A fix run is working on the failing checks.' })
      return { runId }
    },

    start() {
      if (timer) return
      timer = setInterval(() => void tick().catch(() => undefined), deps.tickMs ?? 30_000)
      timer.unref?.()
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = undefined
    }
  }
}
