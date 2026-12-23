import { join } from 'node:path'
import { createHolds } from '@autopilot/shared/shared-cause'
import { isSafeRelativePath } from '@shared/paths'
import { ProjectSchema, newId, type Project, type Run, type RunEvent } from '@shared/domain'
import { toStoredFactory } from '@shared/project-helpers'
import { CI_FIX_MAX_ATTEMPTS } from '@shared/ci-helpers'
import { STANDARD_EXCLUDE } from '@shared/context-defaults'
import { createAppServices, type AppInternals, type Host, type ServiceOptions } from '../../app-services'
import type { ProposalsResult } from '../../engine/engine'
import { AppError } from '../../errors'
import { scrubSecrets } from '../../integrations/ci-logs'
import { assertNotProd, branchMatches, isProdBranch, taskBase } from '@autopilot/shared/branch-guard'
import { SCREENSHOT_BRANCH } from '@autopilot/shared/screenshots'
import { heldForPerson } from '../../integrations/pull-request'
import { addEvidence, evidenceFrom, type Evidence } from '@autopilot/shared/evidence'
import { scanDiff, secretWarnings } from '@autopilot/shared/secret-scan'
import { actionableReviews, allowsProtectedChanges, asksForWork, heldReply, holdForPerson, protectedChangeReason, pushedReply, unsafeChangeReason, renderReviewReport, sandboxRecordReason, scriptsChanged, testArtifactReason, lockfileFollowsManifest, restoreCheckScripts } from '@autopilot/shared/review-fix'
import { existsSync } from 'node:fs'
import { lstat, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { proposedArtifacts, writeArtifact } from '../../artifacts'
import { COMMAND_MARK, runCommand } from '../../exec'
import { leftoversIn, stopProcesses } from '../../process-tree'
import { gitBranches, gitBranchCreate, gitCheckTaskBase, gitCommit, gitDeleteUnpushedBranch, gitDiff, gitDiffAgainstBase, gitFetch, gitMergeBase, gitShowHead, gitLocalBranches, gitPendingFiles, gitPush, gitRepoOfFolder, gitRevertProtected, gitShowAtBase, gitWorktreeRemove } from '../../git'
import { GithubClient } from '../../integrations/github'
import { GithubEditionApi } from '../../integrations/github-edition'
import { LinearEditionClient } from '../../integrations/linear-edition'
import { NotionEditionClient } from '../../integrations/notion-edition'
import { ObsidianEditionClient } from '../../integrations/obsidian-edition'
import { describeVault } from '../../integrations/obsidian-work'
import { TypesafeClient } from '../../integrations/typesafe'
import { taskRequestId, usageHistory } from '@autopilot/shared/usage'
import { followUpCheckLabel, sourceCheckLabel } from '@autopilot/shared/source-label'
import { followUpTool, resolveFollowUpTarget } from '@autopilot/shared/follow-up-target'
import { appIssues, normalizeApp } from '@autopilot/shared/task-app'
import type { AutopilotApi, ChecklistItem, DetectedCommands, EnvView, EvaluationView, PromotionChoice, ProjectCard, WorkBoard } from '@autopilot/shared/api'
import { TASK_SIZES, type EditionProjectConfig, type TaskRow, type TaskSize } from '@autopilot/shared/types'
import { configIssues, EditionProjectConfigSchema } from './config'
import { detectCommands, detectTestTools, type Argv } from './commands'
import { inspectEnv, removeScratch, writeWorktreeEnv, type FilterOptions } from './env'
import { ignoresExistingBranches, parallelBranches, parallelWorkMessage } from '@autopilot/shared/parallel-work'
import { sizeFromLabels } from '@autopilot/shared/size-label'
import { TEST_FILE_GLOBS, buildTestMap } from '@shared/test-map'
import { extractCriteria } from '@shared/task-criteria'
import { buildProjectContext } from '../../context/project-context'
import { readProjectFile } from '../../project-files'
import { buildFixFactory, buildTaskFactory, changedSpecsStep, verificationForFix, withoutAccepted } from './factory-builder'
import { sandboxAvailable } from '../../providers/cli'
import { baseFailuresOfRun } from './prerequisites'
import { draftSkill, learnFrom } from './learned-skills'
import { adoptExternalSkills, type AdoptionResult } from './skill-adoption'
import { createLifecycle } from './lifecycle'
import { createTaskApps, type TaskApps } from './task-app'
import { suggestAppRun } from '../../app-run/detect'
import { MANAGER_ACTION_LABEL, MANAGER_CAUSE_LABEL } from '@shared/manager'
import { createPromotionCheck } from './promotion-check'
import { createScheduler } from './scheduler'
import { EditionStore } from './store'
import { describeResumePlace, resumePoint } from '@shared/resume-helpers'
import { explainVerificationFailure, repeatedResumeWarning } from '@shared/failures-helpers'
import type { BasePort, JudgePort, ManagerPort, PullRequestPort, QuotaPort, RunPort, SourceTask, TaskSourcePort } from './ports'

/**
 * The Autopilot edition's service layer (ADR-0093): the shared services, plus the scheduler, the task lifecycle and the setup.
 * Every rule that makes it autonomous is injected here; `core/policy/decide.ts` and the assisted app's invariants are untouched.
 */

const NO_CRITERIA_NOTE = 'The task lists no acceptance criteria, so the task coverage was judged from its text alone.'

export interface EditionHost extends Host {
  /** The board changed: the window asks for it again. */
  publishWorkChanged?(): void
}

const SECRET = { github: 'integration:github', notion: 'integration:notion', linear: 'integration:linear', typesafe: 'integration:typesafe' } as const
const envOverrideKey = (projectId: string, key: string): string => `edition:env:${projectId}:${key}`
const BRANCH_PATTERN = 'autopilot/{factory}-{run}'
const TICK_MS = 60_000
const PROMOTION_EVERY_MS = 15 * 60_000
const MAX_TEXT = 6000

const sizeFromScore = (score: number | undefined): TaskSize => (score === undefined ? 'L' : score < 0.5 ? 'S' : score < 1.5 ? 'M' : score < 2.5 ? 'L' : 'XL')
const verdictFromProbability = (p: number | undefined): 'clear' | 'pending' | 'unsure' => (p === undefined ? 'unsure' : p >= 0.65 ? 'pending' : p <= 0.25 ? 'clear' : 'unsure')
const joinArgv = (argv: Argv | undefined): string | undefined => (argv ? argv.join(' ') : undefined)

export function createAutopilotServices(host: EditionHost, options: ServiceOptions = {}) {
  const store = new EditionStore(`${host.dataDir}/edition.json`)
  let internals: AppInternals | undefined
  const need = (): AppInternals => {
    if (!internals) throw new AppError('The services are still starting.', 'invalid')
    return internals
  }

  /**
   * Tasks whose ticket carries the authorizing label: their factory ids (ADR-0126). Kept in memory on purpose: after a restart the
   * protected files are put back again, which is the safe side.
   */
  const mayChangeProtected = new Set<string>()
  /** A task's app run on a press (ADR-0134); set once the services exist. */
  let taskApps: TaskApps | undefined
  /**
   * Stops what a command of an earlier run left running in this worktree (ADR-0169): a test server that kept its address after a stop
   * or a crash. Only processes that carry a command's mark and work in the folder, so a person's shell or editor there is never
   * touched, and never while a run works in it. The task's app (ADR-0134) carries no mark. Never throws; how many it stopped.
   */
  const reapWorktree = async (folder: string): Promise<number> => {
    try {
      const real = await realpath(folder)
      const busy = await Promise.all(need().manager.activeProjectPaths().map((path) => realpath(path).catch(() => path)))
      if (busy.includes(real)) return 0
      return (await stopProcesses(leftoversIn(real, COMMAND_MARK))).length
    } catch {
      return 0
    }
  }
  /** The same for every worktree of a project that no run works in. */
  const reapProject = async (projectId: string): Promise<number> => {
    try {
      const project = await need().projects.get(projectId)
      const root = project?.workspace?.worktreeRoot ?? join(host.dataDir, 'worktrees', projectId)
      const folders = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).slice(0, 200)
      let stopped = 0
      for (const entry of folders) stopped += await reapWorktree(join(root, entry.name))
      return stopped
    } catch {
      return 0
    }
  }
  /** A run of the project is about to start: its own app check must find the address free, and so must its tests. */
  const giveWayToRun = async (projectId: string): Promise<void> => {
    await reapProject(projectId)
    if (!taskApps) return
    const project = await need().projects.get(projectId)
    await taskApps.beforeRun(projectId, project?.runApp?.web?.url)
  }
  /** Puts back the `package.json` scripts the checks use, as the base has them. Never throws into a run; names of the scripts it restored. */
  const restoreScriptsOfChecks = async (folder: string, base: string): Promise<string[]> => {
    try {
      const file = join(folder, 'package.json')
      if ((await lstat(file)).isSymbolicLink()) return []
      const [current, before] = [await readFile(file, 'utf8'), await gitShowAtBase(folder, base, 'package.json')]
      if (before === undefined) return []
      const fixed = restoreCheckScripts(current, before)
      if (!fixed) return []
      await writeFile(file, fixed.text)
      return fixed.restored
    } catch {
      return []
    }
  }
  const guardChanges: NonNullable<ServiceOptions['guardChanges']> = async (factory) => {
    if (!factory.id) return []
    const folder = factory.context.projectPath
    const base = factory.workspace?.baseBranch?.trim()
    if (!folder || !base) return []
    // Links, oversized files and what a test run wrote are put back on every task; the protected files only when the ticket does not allow
    // them (ADR-0126, ADR-0140, ADR-0152).
    const mayProtected = mayChangeProtected.has(factory.id)
    // A folder of the worktree that holds its own package.json: a report folder right below it is a runner's.
    const isPackageRoot = (sub: string): boolean => isSafeRelativePath(sub) && existsSync(join(folder, ...sub.split('/'), 'package.json'))
    const done = await gitRevertProtected(
      folder,
      base,
      // A lockfile that changed with the manifest beside it is the task's own dependency change (ADR-0164).
      (path, file, change) => unsafeChangeReason(file) ?? sandboxRecordReason(path, change) ?? testArtifactReason(path, change, isPackageRoot) ?? (mayProtected || lockfileFollowsManifest(path, change.paths) ? undefined : protectedChangeReason(path))
    )
    const reverted = done.map((d) => ({ file: d.path, reason: d.reason }))
    // The scripts the project's checks run are the integration branch's, whatever the task wrote (ADR-0164).
    if (!mayProtected) {
      const restored = await restoreScriptsOfChecks(folder, base)
      if (restored.length > 0) reverted.push({ file: 'package.json', reason: `the scripts the checks run (${restored.join(', ')})` })
    }
    return reverted
  }

  /**
   * What was merged on the remote since the person last pulled is part of the base (ADR-0174): the remote-tracking branches are
   * fetched before a task's worktree is cut. No local branch moves. A project without a remote starts from its own branch.
   */
  const beforeWorkspace: NonNullable<ServiceOptions['beforeWorkspace']> = async (factory) => {
    const path = factory.context.projectPath
    if (factory.workspace?.mode !== 'worktree' || !path) return undefined
    const remote = (await gitRepoOfFolder(path, options.allowLocalRemote).catch(() => undefined))?.remote
    if (!remote) return undefined
    try {
      await gitFetch({ projectPath: path, remote, ...(options.allowLocalRemote ? { allowLocalRemote: true } : {}) })
    } catch (error) {
      throw new AppError(`The newest code could not be fetched, so no task starts from an old copy. ${error instanceof Error ? error.message : ''}`.trim().slice(0, 500), 'config')
    }
    return remote
  }

  /** The environment of a worktree, and its install, before the first step (ADR-0098). A problem here fails the run with its words. */
  const afterWorkspace: NonNullable<ServiceOptions['afterWorkspace']> = async (workspace, factory) => {
    const i = need()
    if (!factory.projectId || workspace.mode !== 'worktree') return
    const project = await i.projects.get(factory.projectId)
    if (!project) throw new AppError('The project of this task no longer exists.', 'not-found')
    const config = await store.getConfig(project.id)
    const overrides: Record<string, string> = {}
    for (const key of config.envOverrides) {
      const value = await i.secrets.get(envOverrideKey(project.id, key))
      if (value !== undefined && value !== null) overrides[key] = value
    }
    // The agent's scratch folder, next to the worktree, starts empty (ADR-0158).
    await removeScratch(workspace.path)
    const written = await writeWorktreeEnv(project.path, workspace.path, { prodHosts: config.prodHosts, overrides, exceptions: config.prodKeyExceptions })
    if (written.missing.length) throw new AppError(`Missing environment keys: ${written.missing.join(', ')}. Add them to the project's .env, or give them a value for the worktree in the setup.`, 'config')
    const commands = await detectCommands(workspace.path)
    if (commands.install) {
      const [file, ...args] = commands.install
      const result = await runCommand(commands.install.join(' '), { cwd: workspace.path, timeoutMs: 15 * 60_000, signal: new AbortController().signal, argv: { file: file as string, args } })
      if (result.exitCode !== 0) throw new AppError(`Installing the dependencies failed (${commands.install.join(' ')}).`, 'config')
      // The browsers a test runner needs are not part of the install (ADR-0157): fixed installers, from the binary the install just made.
      for (const tool of await detectTestTools(workspace.path)) {
        const [toolFile, ...toolArgs] = tool
        const done = await runCommand(tool.join(' '), { cwd: workspace.path, timeoutMs: 15 * 60_000, signal: new AbortController().signal, argv: { file: toolFile as string, args: toolArgs } })
        if (done.exitCode !== 0) throw new AppError(`Installing the test browsers failed (${tool.join(' ')}).`, 'config')
      }
    }
  }

  /** The run that fixes failing checks goes on in the worktree of the run that opened the pull request. */
  const startCiRun: NonNullable<ServiceOptions['startCiRun']> = async (startOptions, trigger) => {
    const i = need()
    const origin = startOptions.origin
    if (trigger !== 'ci' || origin?.source !== 'github' || origin.kind !== 'pr') return undefined
    const row = (await store.tasks()).find((r) => r.pullRequest?.repo === origin.repo && r.pullRequest.number === origin.number)
    if (!row?.runId) return undefined
    return startFixRun(row, startOptions)
  }

  /** A fix run goes on in the worktree of the run that opened the pull request, checked like the task was. */
  const startFixRun = async (row: TaskRow, startOptions: Parameters<NonNullable<ServiceOptions['startCiRun']>>[0]): Promise<{ runId: string }> => {
    const i = need()
    const work = row.runId ? await i.runs.get(row.runId) : null
    if (!work?.workspace) throw new AppError('The run that opened this pull request has no worktree to continue in.', 'invalid')
    await giveWayToRun(row.projectId)
    // It starts from the categories the task chose, so a review that applied then applies again.
    const verification = verificationForFix(work.verification)
    return i.manager.start(startOptions, 'autopilot', { workspace: work.workspace, ...(verification ? { verification } : {}), ...(row.messages?.length ? { steer: row.messages } : {}) })
  }

  /** A fix run for the task's pull request, with the fix factory its watch was made with. */
  const startPullRequestFix = async (row: TaskRow, input: string): Promise<{ runId: string }> => {
    if (!row.pullRequest) throw new AppError('This task has no pull request yet.', 'invalid')
    const { repo, number } = row.pullRequest
    const view = (await need().ci.api.ciWatches()).find((w) => w.watch.ref.repo === repo && w.watch.ref.number === number)
    if (!view?.watch.factoryId) throw new AppError('The pull request has no fix factory to use.', 'invalid')
    return startFixRun(row, { factoryId: view.watch.factoryId, input, origin: { source: 'github', repo, number, kind: 'pr' } })
  }

  /**
   * What an implement or fix step proposed is written into the task's worktree at once, so the checks that follow and the pull request
   * see it (an agent that edits files itself proposes nothing here). Only for this edition's runs, only in a worktree, through the
   * same confined writer as every artifact.
   */
  const applyProposals: NonNullable<ServiceOptions['applyProposals']> = async (run, step) => {
    if (run.trigger !== 'autopilot' || run.workspace?.mode !== 'worktree') return { written: [], refused: [] }
    const result: ProposalsResult = { written: [], refused: [] }
    for (const artifact of await proposedArtifacts(run.id, step.path, step, undefined)) {
      // A block the answer never closed is a file cut short: writing it would replace a good file with half of one (ADR-0114).
      if (artifact.incomplete) {
        result.refused.push({ file: artifact.file, reason: artifact.incomplete })
        continue
      }
      const done = await writeArtifact(run.workspace.path, artifact)
      result.written.push({ file: done.file, bytes: done.bytes })
    }
    return result
  }

  return createAppServices(host, { ...options, beforeWorkspace, afterWorkspace, guardChanges, startCiRun, applyProposals }, (i, base) => {
    internals = i
    const settings = async () => (await i.settings.get()).integrations
    const changed = (): void => host.publishWorkChanged?.()

    // ---- clients, built like the shared integration service builds its own ----
    const linear = new LinearEditionClient({ settings: async () => (await settings()).linear, token: () => i.secrets.get(SECRET.linear), fetch: options.fetch })
    const obsidian = new ObsidianEditionClient({ settings: async () => (await settings()).obsidian })
    const notion = new NotionEditionClient({ settings: async () => (await settings()).notion, token: () => i.secrets.get(SECRET.notion), fetch: options.fetch })
    const github = new GithubClient({ settings: async () => (await settings()).github, storedToken: () => i.secrets.get(SECRET.github), ghPath: options.ghPath, fetch: options.fetch, logHostAllowed: options.logHostAllowed })
    const githubEdition = new GithubEditionApi(github)
    const typesafe = new TypesafeClient({ settings: async () => (await settings()).typesafe, key: () => i.secrets.get(SECRET.typesafe), fetch: options.fetch })
    const typesafeOn = async (): Promise<boolean> => (await settings()).typesafe.enabled && (await i.secrets.has(SECRET.typesafe))

    const projectOf = async (projectId: string): Promise<Project> => {
      const project = await i.projects.get(projectId)
      if (!project) throw new AppError('Project not found.', 'not-found')
      return project
    }
    const repoOf = async (projectId: string): Promise<string | undefined> => (await gitRepoOfFolder((await projectOf(projectId)).path, options.allowLocalRemote))?.repo

    /** Names of the project's own skills whose exact content a person already trusted (ADR-0101). Nothing is trusted here; a skill that is not, is simply not used. */
    const projectSkills = async (projectPath: string): Promise<string[]> => {
      const listing = await need().skills.list({ projectPath }).catch(() => undefined)
      return (listing?.skills ?? []).filter((k) => k.trusted && !k.shadowedBy && k.source === 'project').map((k) => k.name)
    }

    /** Outside skills are fetched, scanned and trusted at most once every six hours per allow-list; a failure just means none. */
    const adopted = new Map<string, { at: number; result: AdoptionResult }>()
    const skillsFor = async (projectPath: string, allowList: readonly string[]): Promise<string[]> => {
      const own = await projectSkills(projectPath)
      if (allowList.length === 0) return own
      const key = allowList.join('\n')
      let hit = adopted.get(key)
      if (!hit || Date.now() - hit.at > 6 * 3_600_000) {
        hit = { at: Date.now(), result: await adoptExternalSkills(need().skills, allowList).catch(() => ({ trusted: [], skipped: [] })) }
        adopted.set(key, hit)
      }
      // The project's own come first and a name is used once (shared/skills-policy.ts `orderSkills`).
      return [...new Set([...own, ...hit.result.trusted])]
    }

    const holds = createHolds()
    const restored = store.paused().then(
      (paused) => {
        if (paused) i.killSwitch.set(true)
      },
      () => undefined
    )

    // ---- the task source of a project, chosen by its setup ----
    const sourceFor = (projectId: string): TaskSourcePort => {
      const pick = async () => ({ config: await store.getConfig(projectId) })
      const obsidianStatusField = (c: EditionProjectConfig): string => (c.source.kind === 'obsidian' ? c.source.statusField : 'status')
      const notionStatusProperty = (c: EditionProjectConfig): string => (c.source.kind === 'notion' ? c.source.statusProperty ?? '' : '')
      return {
        async listReady() {
          const { config } = await pick()
          if (config.source.kind === 'linear') {
            const found = await linear.listReady(config.readyStates, config.source.teamKey ? [config.source.teamKey] : [])
            return found.map((t): SourceTask => ({ id: t.ref.id, ref: t.ref, title: t.title, url: t.url, text: t.description.slice(0, MAX_TEXT), labels: t.labels }))
          }
          if (config.source.kind === 'obsidian') {
            const tasks = await obsidian.listReady(config.source, config.readyStates)
            return tasks.map((t): SourceTask => ({ id: t.id, ref: t.ref, title: t.title, url: '', text: t.text, labels: t.labels }))
          }
          const { assigneeProperty, assigneeUserId, statusProperty } = config.source
          const items = await notion.listAssigned({ assigneeProperty: assigneeProperty ?? '', assigneeUserId: assigneeUserId ?? '', statusProperty: statusProperty ?? '', readyValues: config.readyStates })
          return items.flatMap((item): SourceTask[]  => (item.ref.source === 'notion' ? [{ id: `NOTION-${item.ref.pageId.replace(/-/g, '').toLowerCase()}`, ref: item.ref, title: item.title, url: item.url, text: '', labels: item.labels }] : []))
        },
        async currentState(task) {
          const { config } = await pick()
          if (task.ref.source === 'obsidian') return obsidian.currentState(task.ref, obsidianStatusField(config))
          return task.ref.source === 'linear' ? linear.currentState(task.ref.id) : task.ref.source === 'notion' ? notion.currentStatus(task.ref.pageId, notionStatusProperty(config)) : ''
        },
        async resolveDependency(task, name) {
          const { config } = await pick()
          if (task.ref.source === 'obsidian' && config.source.kind === 'obsidian') {
            const found = await obsidian.resolveLink(config.source, name)
            return found.found ? { found: true, id: found.id, state: found.state } : { found: false }
          }
          if (task.ref.source === 'linear') {
            const found = await linear.lookup(name)
            return found.found ? { found: true, id: name, state: found.state, title: found.title } : { found: false }
          }
          if (task.ref.source === 'notion' && config.source.kind === 'notion') {
            const hex = name.toLowerCase()
            if (!/^[0-9a-f]{32}$/.test(hex)) return undefined
            const found = await notion.lookupPage(hex, notionStatusProperty(config))
            return found.found ? { found: true, id: `NOTION-${hex}`, state: found.state, title: found.title } : { found: false }
          }
          return undefined
        },
        async declaredDependencies(task) {
          // What the tracker itself says blocks the task. A relation that cannot be read is "none known", never a reason to hold every task.
          try {
            if (task.ref.source === 'linear') return await linear.blockersOf(task.ref.id)
            if (task.ref.source === 'notion') return await notion.dependencyPages(task.ref.pageId)
          } catch {
            return []
          }
          return []
        },
        async moveTo(task, state) {
          const { config } = await pick()
          if (task.ref.source === 'obsidian') await obsidian.moveTo(task.ref, obsidianStatusField(config), state)
          else if (task.ref.source === 'linear') await linear.moveTo(task.ref.id, state)
          else if (task.ref.source === 'notion') await notion.setStatus(task.ref.pageId, notionStatusProperty(config), state)
        },
        async comment(task, body) {
          // A note is never commented on: only its status line ever changes (ADR-0109).
          if (task.ref.source === 'obsidian') return
          if (task.ref.source === 'linear') await linear.postComment(task.ref.id, body)
          else if (task.ref.source === 'notion') await notion.appendToPage(task.ref.pageId, body)
        },
        async createFollowUp(task, title, body) {
          const { config } = await pick()
          // The project may write new tasks to another tool than the one it reads (ADR-0136). There is no link across tools: the
          // original is named in the text instead.
          const target = resolveFollowUpTarget(config)
          if (target.kind === 'notion') return notion.createFollowUp(title, body)
          if (target.kind === 'linear') {
            if (!target.teamKey) throw new AppError('Say which Linear team the new tasks go to.', 'config')
            return (await linear.createInTeam(target.teamKey, title, body)).url
          }
          if (target.kind === 'obsidian') {
            if (!target.vaultId || !target.folder?.trim()) throw new AppError('Choose the vault and the folder the new tasks go to.', 'config')
            await obsidian.createFollowUpIn(target.vaultId, target.folder, title, body, task.id)
            return undefined
          }
          if (task.ref.source === 'obsidian') {
            await obsidian.createFollowUp(task.ref, config.source.kind === 'obsidian' ? (config.source.folder ?? '') : '', title, body)
            return undefined
          }
          if (task.ref.source === 'linear') return (await linear.createFollowUp(task.ref.id, title, body)).url
          return notion.createFollowUp(title, body)
        }
      }
    }

    // ---- TypeSafe: sizes and "is anything still being asked" ----
    const judge: JudgePort = {
      async sizeOf(task) {
        // Without the judgment service a person can still say the size, with a label (ADR-0171).
        if (!(await typesafeOn())) return sizeFromLabels(task.labels) ?? 'L'
        // A failure is not hidden behind a default size: it goes up, and the scheduler says so in its notes.
        const score = await typesafe.score({
          state: { title: task.title, description: task.text.slice(0, 3000) },
          question: 'How large is the work this task asks for?',
          criteria: ['a small change in one place', 'a change in a few places', 'a feature across several modules', 'a large change across the whole project']
        })
        return sizeFromScore(score)
      },
      async topics(texts) {
        if (!texts.length || !(await typesafeOn())) return {}
        const questions = Object.fromEntries(texts.map((t) => [t.id, `Does the review comment "${t.id}" still ask for a change that has not been made, or raise a question that is not answered?`]))
        const answers = await typesafe.noulMany({ state: { comments: Object.fromEntries(texts.map((t) => [t.id, t.text.slice(0, 2000)])) }, questions }).catch(() => ({}) as Record<string, number>)
        return Object.fromEntries(texts.map((t) => [t.id, verdictFromProbability(answers[t.id])]))
      }
    }

    // ---- the allowance window: what is left, when it resets, how much has been used ----
    const windows = async () => (await i.quota.allowance()).flatMap((a) => a.windows).filter((w) => !w.stale && typeof w.usedFraction === 'number')
    const quota: QuotaPort = {
      async remaining() {
        const w = await windows()
        return w.length ? Math.max(0, 1 - Math.max(...w.map((x) => x.usedFraction as number))) : null
      },
      async resetAt() {
        const w = (await windows()).sort((a, b) => (b.usedFraction as number) - (a.usedFraction as number))[0]
        const at = w?.resetsAt ? Date.parse(w.resetsAt) : NaN
        return Number.isFinite(at) ? at : undefined
      },
      async used() {
        const w = await windows()
        return w.length ? Math.max(...w.map((x) => x.usedFraction as number)) : null
      }
    }

    // ---- a task's app, on a press (ADR-0134) ----
    taskApps = createTaskApps({
      appRuns: i.appRuns,
      task: async (projectId, taskId) => (await store.tasks(projectId)).find((r) => r.taskId === taskId),
      config: (projectId) => store.getConfig(projectId),
      run: (runId) => i.runs.get(runId),
      isDir: async (path) => (await stat(path).catch(() => null))?.isDirectory() === true,
      ...(host.openExternal ? { openExternal: (url: string) => (host.openExternal as (u: string) => Promise<void>)(url) } : {})
    })
    const apps = taskApps

    /** Which tests import which files, read through the same confined readers as the project context. */
    const testMapOf = async (projectPath: string): Promise<string> => {
      const found = await buildProjectContext(projectPath, { include: [...TEST_FILE_GLOBS], exclude: [], maxBytes: 1_000_000, includeTree: false, projectPath })
      const tests: { path: string; content: string }[] = []
      for (const path of found.files.slice(0, 400)) {
        const file = await readProjectFile(projectPath, path).catch(() => undefined)
        if (file?.content) tests.push({ path, content: file.content })
      }
      return buildTestMap(tests)
    }

    // ---- runs ----
    const runs: RunPort = {
      async start({ projectId, config, task, size, attempt, notes, baseBranch, prerequisite, acceptedChecks, messages }) {
        // A moved base was checked when it was accepted; the guard runs again here, so a setup changed since cannot start on production.
        if (baseBranch) assertNotProd(baseBranch, config, 'worktree')
        const project = await projectOf(projectId)
        await giveWayToRun(projectId)
        if (!project.workspace) throw new AppError('This project has no worktree folder yet. Save its setup again.', 'config')
        // Work for this task that someone else started (a branch that names it) stops the run: a second pull request would only conflict with it (ADR-0166).
        if (!ignoresExistingBranches(task.labels)) {
          const found = parallelBranches(task.id, await gitLocalBranches(project.path).catch(() => [] as string[]))
          if (found.length > 0) throw new AppError(parallelWorkMessage(task.id, found), 'invalid')
        }
        const commands = withoutAccepted(await detectCommands(project.path, config.testScripts), acceptedChecks)
        const common = {
          projectId, worktreeRoot: project.workspace.worktreeRoot ?? join(host.dataDir, 'worktrees', projectId), projectPath: project.path, config, commands, task: { id: task.id, title: task.title },
          // Any command, inside the CLI's sandbox, where one can start on this machine; else the project's checks only (ADR-0158).
          sandbox: sandboxAvailable(),
          skills: await skillsFor(project.path, config.skillRepos),
          ...(project.runApp?.web?.command?.trim() ? { webApp: { command: project.runApp.web.command, url: project.runApp.web.url, readyTimeoutSec: project.runApp.web.readyTimeoutSec } } : {}),
          ...(project.runApp?.android || project.runApp?.ios ? { mobileApp: { ...(project.runApp.android ? { android: project.runApp.android } : {}), ...(project.runApp.ios ? { ios: project.runApp.ios } : {}) } } : {})
        }
        // The fix factory first, so the task's pull request knows which factory fixes its checks.
        const fixer = await i.factories.save(toStoredFactory(buildFixFactory({ ...common, size })))
        // Checks taken as failing on the base are not run, and the pull request says so in fixed words (ADR-0150).
        const acceptedNotes = acceptedChecks?.length ? [`These checks fail on the integration branch itself and were not run for this task: ${acceptedChecks.join(', ')}.`] : []
        // Last, so it never pushes another note out: a task that lists no criteria is reviewed without a checklist.
        const readiness = !prerequisite && task.text && extractCriteria(task.text).length === 0 ? [NO_CRITERIA_NOTE] : []
        const allNotes = [...(notes ?? []), ...acceptedNotes, ...readiness]
        const testMap = config.experiments.testMap ? await testMapOf(project.path).catch(() => '') : ''
        const factory = buildTaskFactory({ ...common, size, ...(prerequisite ? { prerequisite } : {}), ...(acceptedChecks?.length ? { acceptedChecks } : {}), ...(allNotes.length ? { notes: allNotes } : {}), budgetAllows: (scheduler.last()?.remaining ?? 0) >= 0.4, fixFactoryId: fixer.id, ...(testMap ? { testMap } : {}), ...(baseBranch ? { baseBranch } : {}) })
        const saved = await i.factories.save(toStoredFactory(factory))
        if (allowsProtectedChanges(task.labels)) mayChangeProtected.add(saved.id)
        try {
          const started = await i.manager.start({ factoryId: saved.id, input: `${task.id}: ${task.title}`, origin: task.ref, requestId: taskRequestId(projectId, task.id, attempt) }, 'autopilot', messages?.length ? { steer: messages } : undefined)
          return { runId: started.runId }
        } catch (error) {
          // A start that is tried again every few minutes (ADR-0174) must not leave its two factories behind each time.
          for (const id of [saved.id, fixer.id]) await i.factories.delete(id).catch(() => undefined)
          throw error
        }
      },
      steer: (runId, message) => i.manager.steer(runId, message),
      async resume(runId, message) {
        const earlier = await i.runs.get(runId)
        if (earlier?.factory.projectId) await giveWayToRun(earlier.factory.projectId)
        const resumed = await i.manager.resume(runId, undefined, { steer: message ? [message] : [] })
        const point = earlier ? resumePoint(earlier.factory.steps, earlier.stepRuns) : undefined
        // The runs this one was resumed from, newest first (at most ten): the same failure again and again is said, not stopped.
        const chain: Run[] = []
        for (let run: Run | null | undefined = earlier, n = 0; run && n < 10; n++) {
          chain.push(run)
          run = run.resumedFrom ? await i.runs.get(run.resumedFrom) : undefined
        }
        const warning = repeatedResumeWarning(chain)
        return { runId: resumed.runId, ...(point ? { from: describeResumePlace(point) } : {}), ...(warning ? { warning } : {}) }
      },
      cancel: async (runId) => void i.manager.cancel(runId),
      async status(runId) {
        const run = await i.runs.get(runId)
        if (!run) return 'unknown'
        return run.status === 'succeeded' ? 'succeeded' : run.status === 'failed' ? 'failed' : run.status === 'cancelled' ? 'cancelled' : run.status === 'awaiting-approval' ? 'paused' : 'running'
      },
      async ending(runId) {
        const run = await i.runs.get(runId)
        return run ? { ...(run.finishedAt ? { at: run.finishedAt } : {}), ...(run.error ? { error: run.error } : {}) } : undefined
      }
    }

    // ---- pull requests ----
    const prPort: PullRequestPort = {
      async state(repo, number) {
        const status = await i.ci.api.getPrStatus({ repo, number })
        return { state: status.state, checks: status.ci, headSha: status.headSha, failing: status.checks.filter((c) => c.conclusion === 'failure' || c.conclusion === 'timed_out').map((c) => c.name), url: `https://github.com/${repo}/pull/${number}` }
      },
      reviewState: (repo, number) => githubEdition.reviewState(repo, number),
      requestReviewers: (repo, number, reviewers) => githubEdition.requestReviewers(repo, number, reviewers),
      async merge(repo, number, headSha, input, config) {
        const merged = await githubEdition.mergeIfAllowed(repo, number, input, config, headSha)
        return { merged: merged.merged, ...(merged.sha ? { sha: merged.sha } : {}) }
      },
      markDraft: (repo, number) => githubEdition.markDraft(repo, number),
      markReady: (repo, number) => githubEdition.markReady(repo, number),
      baseLanded: async (repo, base, integration) => {
        const cmp = await githubEdition.compare(repo, integration, base).catch(() => ({ status: 'unknown' as const }))
        return cmp.status === 'behind' || cmp.status === 'identical'
      },
      retarget: (repo, number, config) => githubEdition.retarget(repo, number, config),
      async nextReviewFix(repo, number, handled, reviewers) {
        const reviews = await githubEdition.submittedReviews(repo, number)
        // The permission is asked of the API, once per person, and only for a review that could start something.
        const named = new Set(reviewers.users.map((u) => u.toLowerCase()))
        const allowed = new Map<string, boolean>()
        for (const login of new Set(reviews.filter((r) => r.actor === 'User' && !handled.includes(r.id) && asksForWork(r)).map((r) => r.login)))
          if (!named.has(login.toLowerCase())) allowed.set(login, await githubEdition.canWrite(repo, login))
        const [first] = actionableReviews(reviews, handled, reviewers.users, (login) => allowed.get(login) === true)
        if (!first) return undefined
        const replyTo = first.comments.find((c) => c.databaseId)?.databaseId
        return { id: first.id, comments: first.comments.length, report: renderReviewReport(repo, number, first, scrubSecrets), ...(replyTo ? { replyTo } : {}) }
      },
      async updateBranch(row, config) {
        const work = row.runId ? await i.runs.get(row.runId) : null
        const path = work?.workspace?.path
        if (!path) throw new AppError('The run that opened this pull request has no worktree to continue in.', 'invalid')
        const remote = (await gitRepoOfFolder(path, options.allowLocalRemote))?.remote
        if (!remote) throw new AppError('The worktree has no remote to bring the integration branch from.', 'config')
        const merged = await gitMergeBase({ projectPath: path, remote, branch: taskBase(row, config), ...(options.allowLocalRemote ? { allowLocalRemote: true } : {}) })
        return merged.result === 'conflict' ? { result: 'conflict', files: merged.files } : { result: merged.result }
      },
      async startMergeCheck(row) {
        const input = 'The integration branch was merged into this pull request branch. Nothing is known to fail. Check that the change still works with what came in, and change something only if a check or a review finds a problem.'
        return startPullRequestFix(row, input)
      },
      async startReviewFix(row, review) {
        return startPullRequestFix(row, review.report)
      },
      async startFix(row) {
        if (!row.pullRequest) throw new AppError('This task has no pull request yet.', 'invalid')
        // The watch is made with the CI default (2 attempts); the project's own limit is the one that counts here.
        const config = await store.getConfig(row.projectId)
        await i.ci.api.updateWatch({ repo: row.pullRequest.repo, number: row.pullRequest.number }, { maxAttempts: Math.max(1, Math.min(config.maxFixAttempts, CI_FIX_MAX_ATTEMPTS)) })
        const result = await i.ci.api.fixNow({ repo: row.pullRequest.repo, number: row.pullRequest.number })
        if ('skipped' in result) throw new AppError(result.skipped, 'invalid')
        return { runId: result.runId }
      }
    }

    const worktrees = {
      async remove(row: TaskRow): Promise<void> {
        const run = row.runId ? await i.runs.get(row.runId) : null
        if (run?.workspace?.mode !== 'worktree') return
        await apps.beforeRemove(row.projectId, run.workspace.path)
        await reapWorktree(run.workspace.path)
        await gitWorktreeRemove(run.workspace.sourcePath, run.workspace.path)
      },
      async discardUntouched(row: TaskRow): Promise<boolean> {
        const run = row.runId ? await i.runs.get(row.runId) : null
        if (run?.workspace?.mode !== 'worktree') return false
        const { path, sourcePath, branch } = run.workspace
        if ((await gitPendingFiles(path)).files.length > 0) return false
        await worktrees.remove(row)
        if (branch) await gitDeleteUnpushedBranch(sourcePath, branch)
        return true
      }
    }

    // A wrong base a run reported (ADR-0138): the report is model output, so the branch is used only once the guard and git accept it.
    const basePort: BasePort = {
      async report(runId) {
        const run = await i.runs.get(runId)
        return run?.trigger === 'autopilot' ? run.stepRuns.find((s) => s.baseReport)?.baseReport : undefined
      },
      async check(projectId, report, config) {
        if (branchMatches(SCREENSHOT_BRANCH, report.branch)) return { ok: false, why: 'not-found' }
        try {
          assertNotProd(report.branch, config, 'worktree')
        } catch {
          return { ok: false, why: 'production' }
        }
        const project = await projectOf(projectId)
        const checked = await gitCheckTaskBase(project.path, { branch: report.branch, integration: config.integrationBranch, missing: report.missing })
        return checked.ok ? { ok: true, branch: report.branch } : checked
      }
    }

    const followUps = async (runId: string) => {
      const run = await i.runs.get(runId)
      return (run?.stepRuns ?? []).flatMap((s) => s.followUps ?? []).filter((f) => f.dismissedAt === undefined && f.startedRunId === undefined).map((f) => ({ title: f.title, detail: f.detail, ...(f.reason ? { reason: f.reason } : {}) }))
    }

    /** Counts what repeats (a failing check, a review category that did not pass) and proposes a skill by pull request once it is clear. */
    const learn = async (row: TaskRow, config: EditionProjectConfig, pattern: string): Promise<void> => {
      if (!config.learnSkills) return
      const step = learnFrom(await store.patterns(), pattern, row.taskId)
      await store.setPatterns(step.counts)
      if (!step.propose) return
      const drafted = draftSkill(step.propose.key, step.propose.tasks)
      const repo = await repoOf(row.projectId)
      if (!drafted || !repo) return
      await githubEdition.proposeNewFile({ repo, base: config.integrationBranch, prodBranches: config.prodBranches, branch: `autopilot/learned-${drafted.name}`, path: drafted.path, content: drafted.content, title: `Add the skill ${drafted.name}`, body: `The same thing came up on ${step.propose.tasks.length} tasks. This adds a short skill so later tasks look for it first. Review it like any change.` })
    }
    // The manager for a failed task run (ADR-0120). It diagnoses, and starts a fix only for what the shared rules allow (`mayFix`: a model
    // step, one fix per failure); the lifecycle allows one go per task and only when the project switched `managerActs` on.
    const managerPort: ManagerPort = {
      async onRunFailed(runId) {
        const records = await i.failures.list()
        const record = records.find((r) => r.runId === runId && r.kind !== 'cancelled' && r.stepPath) ?? records.find((r) => r.runId === runId && r.kind !== 'cancelled')
        if (!record) return { why: 'The manager found nothing recorded about this failure.' }
        const diagnosed = await i.failureManager.diagnose(record.id)
        const found = diagnosed.diagnosis
        if (!found) return { why: 'The manager could not tell what went wrong.' }
        const label = MANAGER_CAUSE_LABEL[found.cause]
        if (found.action !== 'fix-and-retry') return { why: `The manager's reading: ${label}. It needs a person: ${MANAGER_ACTION_LABEL[found.action].toLowerCase()}.` }
        // A fix that cannot be applied (the failing step is not one a model writes) still leaves the reading for the person.
        try {
          return { started: await i.failureManager.applyFix(record.id, undefined, 'manager'), cause: label }
        } catch {
          return { why: `The manager's reading: ${label}. It could not retry this step, so it needs a person.` }
        }
      }
    }
    let scheduler: ReturnType<typeof createScheduler>
    const lifecycle = createLifecycle({
      store, source: sourceFor, pr: prPort, judge, quota, runs, worktrees, followUps, manager: managerPort, base: basePort,
      prerequisites: {
        blocking: async (runId) => {
          const run = await i.runs.get(runId)
          return run ? baseFailuresOfRun(run).blocking : []
        },
        measured: async (runId) => {
          const run = await i.runs.get(runId)
          return run ? baseFailuresOfRun(run).measured : []
        },
        passesAgain: async (runId) => {
          const run = await i.runs.get(runId)
          const path = run?.workspace?.path
          if (!run || !path) return false
          const failing = baseFailuresOfRun(run).failing
          if (failing.length === 0) return false
          const commands = await detectCommands(path)
          for (const name of failing) {
            const argv = commands[name]
            if (!argv || argv.length === 0) return false
            const [file, ...args] = argv
            const result = await runCommand(argv.join(' '), { cwd: path, timeoutMs: 15 * 60_000, signal: new AbortController().signal, argv: { file: file as string, args } })
            if (result.exitCode !== 0) return false
          }
          return true
        }
      },
      explain: async (runId) => {
        const run = await i.runs.get(runId)
        return run ? explainVerificationFailure(run) : undefined
      },
      holds,
      onFailurePattern: (row, config, pattern) => learn(row, config, pattern),
      afterTerminal: () => {
        changed()
        void Promise.resolve(scheduler?.evaluate()).then(changed, () => undefined)
      }
    })
    scheduler = createScheduler({
      store, source: sourceFor, judge, quota, runs, paused: () => i.killSwitch.paused,
      onStartFailure: (row, reason) => lifecycle.block(row, reason),
      holds,
      onStartHeld: (row, reason) => lifecycle.startHeld(row, reason),
      onNeedsAnswer: (row, reason) => lifecycle.block(row, reason)
    })
    const promotion = createPromotionCheck({
      store, source: sourceFor, repoOf,
      github: { liveDeployment: (r, e) => githubEdition.liveDeployment(r, e), latestRelease: (r) => githubEdition.latestRelease(r), branchHead: (r, b) => githubEdition.branchHead(r, b), compare: (r, b, h) => githubEdition.compare(r, b, h) }
    })

    // ---- what finished runs mean ----
    const finishFix = async (run: Run, row: TaskRow): Promise<void> => {
      const projectPath = run.workspace?.path
      const pr = row.pullRequest
      if (!projectPath || !pr) return
      // The fix's files are already in the worktree (applyProposals); what is left is one commit and the push the policy allows.
      const pending = await gitPendingFiles(projectPath)
      // A merge check always pushes: the merge commit is ahead of the pull request even when the check changed nothing.
      if (pending.files.length === 0 && row.fixKind !== 'merge') return
      const paths = pending.files.map((f) => f.path)
      // What can change how the project is built, run or released is never pushed without a person (ADR-0104).
      let scripts = false
      for (const p of paths.filter((x) => x === 'package.json' || x.endsWith('/package.json'))) {
        const after = await readFile(join(projectPath, ...p.split('/')), 'utf8').catch(() => undefined)
        if (scriptsChanged(await gitShowHead(projectPath, p).catch(() => undefined), after)) scripts = true
      }
      const hold = holdForPerson(paths, scripts)
      if (hold.hold) {
        const diff = `Files: ${paths.slice(0, 40).join(', ')}\n\n${await gitDiff(projectPath).catch(() => '')}`
        await githubEdition.reply(pr.repo, pr.number, heldReply(hold.reasons, diff), row.fixReview?.replyTo).catch(() => undefined)
        const why = `A fix needs your approval: it changes ${hold.reasons.join(', ')}. The proposed change is in a comment on the pull request.`
        if (row.fixKind !== 'review') return lifecycle.block(row, why)
        const fresh = (await store.tasks(row.projectId)).find((t) => t.taskId === row.taskId)
        if (fresh) await store.upsertTask({ ...fresh, reason: why.slice(0, 500), updatedAt: Date.now() })
        return
      }
      if (paths.length > 0) await gitCommit({ projectPath, message: row.fixKind === 'review' ? `Address review comments (${row.taskId})` : row.fixKind === 'merge' ? `Adjust after merging the integration branch (${row.taskId})` : `Fix failing checks (${row.taskId})`, files: paths })
      const pushed = await i.ci.pushAutopilotFix(run.id)
      if (row.fixKind === 'review' && row.fixReview) await githubEdition.reply(pr.repo, pr.number, pushedReply(pushed.sha, row.fixReview.comments), row.fixReview.replyTo).catch(() => undefined)
      await recordEvidence(row, run, pushed.sha, 'fix', paths)
    }
    /**
     * What was checked on a commit of the pull request, from the run's stored events: kept on the task for the merge gate, and shown in the
     * description. A failure to write the description changes nothing else. A change that touched paths before keeps them (the rules ask about the whole change).
     */
    const recordEvidence = async (row: TaskRow, run: Run, sha: string, source: Evidence['source'], paths: readonly string[]): Promise<void> => {
      const wt = run.workspace?.path
      // The task's own change, against the branch it lands on: a task stacked on another branch is not shown that branch's work (ADR-0138).
      const integration = taskBase(row, await store.getConfig(row.projectId))
      const remote = wt ? (await gitRepoOfFolder(wt, options.allowLocalRemote).catch(() => undefined))?.remote : undefined
      // A diff that cannot be read is a doubt, not a clean answer: it becomes a warning like a finding (the gate treats doubt as a no).
      const diff = wt && remote ? await gitDiffAgainstBase(wt, remote, integration).catch(() => null) : ''
      const scan = diff === null ? { hits: [], incomplete: 'the diff could not be read' } : scanDiff(diff)
      const secrets = [...secretWarnings(scan.hits), ...(scan.incomplete ? [`Secret scan incomplete: ${scan.incomplete}`] : [])]
      const pr = row.pullRequest
      if (!pr || !/^[0-9a-f]{40}$/.test(sha)) return
      const events = await i.runs.events(run.id).catch(() => [])
      const fresh = (await store.tasks(row.projectId)).find((t) => t.taskId === row.taskId) ?? row
      const before = fresh.evidence?.[fresh.evidence.length - 1]
      const all = source === 'fix' && before ? [...new Set([...before.paths, ...paths])] : [...paths]
      const made = evidenceFrom(events, { sha, at: Date.now(), source, paths: all, secrets })
      if (!made) return
      const list = addEvidence(fresh.evidence, made)
      await store.upsertTask({ ...fresh, evidence: list, updatedAt: Date.now() })
      await githubEdition.publishEvidence(pr.repo, pr.number, list).catch(() => undefined)
      // What repeats across tasks becomes a proposal, from the category only (ADR-0108).
      const config = await store.getConfig(row.projectId)
      for (const category of made.failed) if (category !== 'baseline') await learn(fresh, config, `review found: ${category}`).catch(() => undefined)
    }
    /** The pictures a run took go into its task's pull request description (ADR-0094). A failure leaves a note and changes nothing else. */
    const publishShots = async (run: Run, row: TaskRow): Promise<void> => {
      const pr = row.pullRequest
      if (!pr) return
      const names = run.stepRuns.flatMap((sr) => sr.screenshots ?? []).map((s) => s.name)
      if (names.length === 0) return
      const shots: { name: string; png: Uint8Array }[] = []
      for (const name of names) {
        const png = await i.runs.readScreenshot(run.id, name).catch(() => null)
        if (png) shots.push({ name, png })
      }
      try {
        const config = await store.getConfig(row.projectId)
        const webHost = (await i.integrations.githubWebHosts())[0] ?? 'github.com'
        await githubEdition.publishScreenshots({ repo: pr.repo, number: pr.number, webHost, taskId: row.taskId, runId: run.id, shots, prodBranches: config.prodBranches })
      } catch (error) {
        const fresh = (await store.tasks(row.projectId)).find((t) => t.taskId === row.taskId)
        if (fresh) await store.upsertTask({ ...fresh, reason: `Screenshots were not added to the pull request: ${error instanceof Error ? error.message : 'unknown error'}`.slice(0, 500), updatedAt: Date.now() })
      }
    }

    const stopListening = i.onRunEvent((event: RunEvent) => {
      void (async () => {
        if (event.type === 'pr.opened') {
          const row = (await store.tasks()).find((r) => r.runId === event.runId)
          if (row) {
            // A run that cannot be read cannot say that nothing is open: the pull request then waits for a person (ADR-0176).
            const run = await i.runs.get(event.runId).catch(() => undefined)
            const needsPerson = run ? heldForPerson(run).map((h) => h.category) : (['acceptance'] as const).slice()
            await lifecycle.onPullRequestOpened(event.runId, { repo: event.repo, number: event.number, url: event.url }, needsPerson)
            const opened = (await store.tasks(row.projectId)).find((t) => t.taskId === row.taskId)
            if (run && opened) {
              await publishShots(run, opened)
              const state = await prPort.state(event.repo, event.number).catch(() => undefined)
              const committed = (await i.runs.events(run.id).catch(() => [])).flatMap((e) => (e.type === 'git.committed' ? e.files : []))
              if (state?.headSha) await recordEvidence(opened, run, state.headSha, 'work', committed)
            }
          }
        } else if (event.type === 'run.finished') {
          const run = await i.runs.get(event.runId)
          if (!run || run.trigger !== 'autopilot') return
          // What the agent made only to try something goes when the run ends (ADR-0158).
          if (run.workspace?.mode === 'worktree') await removeScratch(run.workspace.path).catch(() => undefined)
          if (run.workspace?.mode === 'worktree') await reapWorktree(run.workspace.path)
          const row = (await store.tasks()).find((r) => r.fixRunId === event.runId)
          if (row && row.runId !== event.runId && event.status === 'succeeded') {
            await finishFix(run, row).catch(() => undefined)
            await publishShots(run, row)
          }
          await lifecycle.onRunFinished(event.runId, event.status === 'succeeded' ? 'succeeded' : event.status === 'cancelled' ? 'cancelled' : 'failed', event.error)
        }
        changed()
      })().catch(() => undefined)
    })

    // ---- the loop ----
    let timer: ReturnType<typeof setInterval> | undefined
    let lastPromotion = 0
    let evaluation: EvaluationView | undefined
    const tick = async (): Promise<void> => {
      await restored
      if (i.killSwitch.paused) return
      await lifecycle.reconcile()
      await lifecycle.sweep()
      evaluation = await scheduler.evaluate()
      if (Date.now() - lastPromotion >= PROMOTION_EVERY_MS) {
        lastPromotion = Date.now()
        for (const id of await store.projectIds()) await promotion.check(id).catch(() => [])
      }
      changed()
    }

    // ---- setup and board ----
    const card = async (project: Project): Promise<ProjectCard> => {
      const config = await store.getConfig(project.id)
      return { id: project.id, name: project.name, path: project.path, enabled: config.enabled, source: config.source.kind, ready: configIssues(config).length === 0 }
    }
    const listProjects = async (): Promise<Project[]> => (await i.projects.list()).filter((p) => !p.archivedAt)

    const envView = async (projectId: string): Promise<EnvView> => {
      const project = await projectOf(projectId)
      const config = await store.getConfig(projectId)
      const { report } = await inspectEnv(project.path, { prodHosts: config.prodHosts, exceptions: config.prodKeyExceptions, overrides: Object.fromEntries(config.envOverrides.map((k) => [k, ''])) })
      return { ...report, overrides: config.envOverrides }
    }

    const commandsView = async (projectId: string): Promise<DetectedCommands> => {
      const config = await store.getConfig(projectId)
      const found = await detectCommands((await projectOf(projectId)).path, config.testScripts)
      const specs = changedSpecsStep(found)?.command
      return { source: found.source, extraTests: (found.extraTests ?? []).map((argv) => argv.join(' ')), ...(specs ? { changedSpecs: `${specs} <changed specs>` } : {}), install: joinArgv(found.install), lint: joinArgv(found.lint), typecheck: joinArgv(found.typecheck), format: joinArgv(found.format), test: joinArgv(found.test), build: joinArgv(found.build) }
    }

    const branchNames = async (projectId: string): Promise<string[]> => {
      const path = (await projectOf(projectId)).path
      const info = await gitBranches(path, options.allowLocalRemote)
      return [...new Set([...info.branches.map((b) => b.branch), ...(await gitLocalBranches(path))])].sort((a, b) => a.localeCompare(b))
    }

    /** What stops a project from being switched on: its setup, and the app-wide switches the fixes need (ADR-0095). */
    const enableIssues = async (projectId: string, config: EditionProjectConfig): Promise<string[]> => {
      const issues = configIssues(config, await branchNames(projectId).catch(() => undefined))
      const github = (await i.settings.get()).integrations.github
      if (!github.enabled || github.ci?.watch !== true || github.ci?.autoFix !== true) issues.push('Turn on "Follow and fix the checks" in Settings → Integrations → GitHub: without it a failing check is never fixed.')
      return issues
    }

    const work: AutopilotApi['work'] = {
      async board(): Promise<WorkBoard> {
        await restored
        const projects = await Promise.all((await listProjects()).map(card))
        const last = scheduler.last()
        return { projects, tasks: await store.tasks(), ...(last ? { evaluation: last } : evaluation ? { evaluation } : {}), paused: i.killSwitch.paused }
      },
      async evaluateNow() {
        await restored
        holds.clear()
        // Pausing stops fixes and merges too: reconcile starts both, so it waits with everything else (the scheduler says why).
        if (!i.killSwitch.paused) await lifecycle.reconcile()
        const result = await scheduler.evaluate()
        changed()
        return result
      },
      stopTask: async (projectId, taskId) => (await lifecycle.stop(projectId, taskId), changed()),
      async setTaskSize(projectId, taskId, size) {
        if (!TASK_SIZES.includes(size)) throw new AppError('The size must be S, M, L or XL.', 'invalid')
        const row = (await store.tasks(projectId)).find((r) => r.taskId === taskId)
        if (!row) throw new AppError('This task is not on the board.', 'not-found')
        await store.upsertTask({ ...row, size })
        changed()
      },
      async steerTask(projectId, taskId, message) {
        if (message.length > 20_000) throw new AppError('The message is too long.', 'invalid')
        // A stopped task goes on with the message, and that starts work now: it waits while autonomy is paused, like any resume.
        const row = (await store.tasks(projectId)).find((r) => r.taskId === taskId)
        if (row && row.phase !== 'working' && i.killSwitch.paused) throw new AppError('Autonomy is paused. Switch it back on to continue a task.', 'invalid')
        await lifecycle.steer(projectId, taskId, message)
        changed()
      },
      resumeTask: async (projectId, taskId) => {
        await restored
        holds.clear()
        // A resume starts work now, so it waits while autonomy is paused (a task put back in the queue would wait there anyway).
        if (i.killSwitch.paused) throw new AppError('Autonomy is paused. Switch it back on to continue a task.', 'invalid')
        await lifecycle.resume(projectId, taskId)
        changed()
      },
      acceptInherited: async (projectId, taskId) => {
        if (i.killSwitch.paused) throw new AppError('Autonomy is paused. Switch it back on to continue a task.', 'invalid')
        await lifecycle.acceptInherited(projectId, taskId)
        changed()
      },
      async setProjectEnabled(projectId, enabled) {
        const config = await store.getConfig(projectId)
        if (enabled) {
          const issues = await enableIssues(projectId, config)
          if (issues.length) throw new AppError(issues.join(' '), 'config')
        }
        await store.setConfig(projectId, { ...config, enabled })
        changed()
      },
      async usage() {
        const [runs, rows, projects] = await Promise.all([i.runs.list(), store.tasks(), listProjects()])
        return usageHistory({ runs, rows, projects, now: Date.now() })
      }
    }

    const setup: AutopilotApi['setup'] = {
      async addProject(path) {
        const existing = (await i.projects.list()).find((p) => p.path === path)
        if (existing) return card(existing)
        const now = Date.now()
        const saved = await i.projects.save(ProjectSchema.parse({ id: newId('prj'), name: path.split('/').filter(Boolean).pop() ?? path, path, context: { include: [], exclude: [...STANDARD_EXCLUDE], maxBytes: 60_000, includeTree: true }, createdAt: now, updatedAt: now }))
        return card(saved)
      },
      async removeProject(projectId) {
        if ((await store.tasks(projectId)).some((t) => t.phase === 'working' || t.phase === 'waiting-checks')) throw new AppError('Stop the tasks of this project first.', 'invalid')
        await store.removeProject(projectId)
        await i.projects.delete(projectId)
        changed()
      },
      get: (projectId) => store.getConfig(projectId),
      async save(projectId, raw) {
        const project = await projectOf(projectId)
        const config = normalizeApp(EditionProjectConfigSchema.parse(raw) as EditionProjectConfig)
        const appProblems = appIssues(config.app)
        if (appProblems.length) throw new AppError(appProblems.join(' '), 'invalid')
        if (config.enabled) {
          const issues = await enableIssues(projectId, config)
          if (issues.length) throw new AppError(issues.join(' '), 'config')
        }
        // A vault must be one of the vaults in Settings: the folder and the name in the setup are only ever read inside it (ADR-0109).
        const vaultId = config.source.kind === 'obsidian' ? config.source.vaultId : undefined
        if (vaultId && !(await settings()).obsidian.vaults.some((v) => v.id === vaultId)) throw new AppError('That vault is not in Settings → Integrations → Obsidian.', 'config')
        const target = resolveFollowUpTarget(config)
        if (target.kind === 'obsidian' && target.vaultId && !(await settings()).obsidian.vaults.some((v) => v.id === target.vaultId)) throw new AppError('The vault for new tasks is not in Settings → Integrations → Obsidian.', 'config')
        await store.setConfig(projectId, config)
        // Every task works in a worktree cut from the integration branch; the project owns that, as it owns the folder.
        await i.projects.save({ ...project, ...(vaultId ? { obsidianVaultId: vaultId } : {}), workspace: { mode: 'worktree', branchPattern: BRANCH_PATTERN, worktreeRoot: join(host.dataDir, 'worktrees', projectId), baseBranch: config.integrationBranch }, updatedAt: Date.now() })
        changed()
        return card(project)
      },
      async checklist(projectId): Promise<ChecklistItem[]> {
        const project = await projectOf(projectId)
        const config = await store.getConfig(projectId)
        const statuses = await i.integrations.api.status()
        const has = (kind: string) => statuses.find((s) => s.kind === kind)?.configured === true && statuses.find((s) => s.kind === kind)?.enabled === true
        const repo = await gitRepoOfFolder(project.path, options.allowLocalRemote).catch(() => null)
        const names = await branchNames(projectId).catch(() => [] as string[])
        const env = await envView(projectId).catch(() => undefined)
        const ciSettings = (await i.settings.get()).integrations.github.ci
        const watching = ciSettings?.watch === true && ciSettings?.autoFix === true
        const items: ChecklistItem[] = [
          { id: 'github', label: 'GitHub is connected', ok: has('github'), hint: 'Settings → Integrations → GitHub.' },
          { id: 'checks', label: 'Following and fixing pull request checks is on', ok: watching, hint: 'Settings → Integrations → GitHub: follow and fix the checks of the pull requests it opens.' },
          { id: 'source', label: sourceCheckLabel(config.source.kind), ok: has(config.source.kind), hint: 'Settings → Integrations.' },
          ...(followUpTool(config) !== config.source.kind ? [{ id: 'follow-ups', label: followUpCheckLabel(followUpTool(config)), ok: has(followUpTool(config)), hint: 'Settings → Integrations.' }] : []),
          { id: 'typesafe', label: 'TypeSafe is connected (sizes, review topics)', ok: has('typesafe'), hint: 'Without it every task counts as large and a review comment blocks the merge.' },
          { id: 'remote', label: 'The folder is a git repository with a GitHub remote', ok: !!repo, hint: 'The pull request needs a repository on GitHub.' },
          { id: 'integration', label: `The branch "${config.integrationBranch}" exists`, ok: names.includes(config.integrationBranch), hint: 'Create it from the setup: nothing starts without an integration branch.' },
          { id: 'ready', label: 'A ready state is chosen', ok: config.readyStates.length > 0 },
          { id: 'taken', label: 'The state for "work started" is chosen', ok: !!config.stateMap.taken },
          { id: 'env', label: 'Every key the project needs has a usable value', ok: !env || env.missing.length === 0, hint: env?.missing.length ? `Missing: ${env.missing.join(', ')}` : undefined }
        ]
        return items.map((item) => (item.hint === undefined ? { id: item.id, label: item.label, ok: item.ok } : item))
      },
      env: envView,
      async setEnvOverride(projectId, key, value) {
        const config = await store.getConfig(projectId)
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,100}$/.test(key)) throw new AppError('That is not a valid variable name.', 'invalid')
        await i.secrets.set(envOverrideKey(projectId, key), value)
        if (!config.envOverrides.includes(key)) await store.setConfig(projectId, { ...config, envOverrides: [...config.envOverrides, key] })
        return envView(projectId)
      },
      async clearEnvOverride(projectId, key) {
        const config = await store.getConfig(projectId)
        await i.secrets.delete(envOverrideKey(projectId, key))
        await store.setConfig(projectId, { ...config, envOverrides: config.envOverrides.filter((k) => k !== key) })
        return envView(projectId)
      },
      commands: commandsView,
      async suggestApp(projectId) {
        const web = (await suggestAppRun((await projectOf(projectId)).path).catch(() => ({}) as Awaited<ReturnType<typeof suggestAppRun>>)).web
        return web?.command ? { command: web.command, url: web.url } : null
      },
      branches: branchNames,
      async createIntegrationBranch(projectId, name) {
        const project = await projectOf(projectId)
        const config = await store.getConfig(projectId)
        if (isProdBranch(name, config.prodBranches)) throw new AppError('That is a production branch. Choose another name.', 'invalid')
        const from = (await gitBranches(project.path, options.allowLocalRemote)).current
        if (!from) throw new AppError('The project is on no branch, so there is nothing to cut the new one from.', 'invalid')
        // Cut at the current commit without switching: the project's checkout is left as it is. When the folder has a GitHub remote the
        // branch is pushed too (this is the person's own press), because the pull requests are opened against it there.
        await gitBranchCreate(project.path, name)
        const repo = await repoOf(projectId)
        if (repo) await gitPush({ projectPath: project.path, repo, branch: name, requireCheckedOut: false, ...(options.allowLocalRemote ? { allowLocalRemote: true } : {}) })
        return branchNames(projectId)
      },
      async promotionChoices(projectId): Promise<PromotionChoice[]> {
        const repo = await repoOf(projectId)
        const config = await store.getConfig(projectId)
        const found = repo ? await githubEdition.promotionOptions(repo).catch(() => ({ deploymentEnvironments: [], hasReleases: false })) : { deploymentEnvironments: [], hasReleases: false }
        const choices: PromotionChoice[] = [
          ...found.deploymentEnvironments.map((environment, n) => ({ signal: { kind: 'deployment' as const, environment }, label: `A GitHub deployment to "${environment}"`, suggested: n === 0 })),
          ...(found.hasReleases ? [{ signal: { kind: 'release' as const }, label: 'A new release or tag', suggested: found.deploymentEnvironments.length === 0 }] : []),
          ...config.prodBranches.map((branch) => ({ signal: { kind: 'branch' as const, branch }, label: `A merge into ${branch}`, suggested: false })),
          { signal: { kind: 'none' as const }, label: 'Do not follow it. The task ends at the merge into the integration branch.', suggested: found.deploymentEnvironments.length === 0 && !found.hasReleases }
        ]
        return choices
      },
      async sourceStates(projectId) {
        const config = await store.getConfig(projectId)
        if (config.source.kind === 'notion') {
          const wanted = config.source.statusProperty
          return (await notion.describeBoard()).statuses.find((s) => s.name === wanted)?.options ?? []
        }
        if (config.source.kind === 'obsidian') {
          const { vaultId, statusField } = config.source
          if (!vaultId) return []
          const info = await describeVault((await settings()).obsidian, vaultId).catch(() => undefined)
          return info?.fields.find((f) => f.name === statusField)?.values ?? []
        }
        return []
      }
    }

    const taskApp: AutopilotApi['taskApp'] = {
      status: (projectId, taskId) => apps.status(projectId, taskId),
      start: async (projectId, taskId) => apps.start(projectId, taskId),
      stop: (projectId, taskId) => apps.stop(projectId, taskId),
      open: (projectId, taskId) => apps.open(projectId, taskId)
    }

    return {
      work,
      /** The pause is kept, so that opening the app again does not start work a person had paused. */
      autonomy: {
        async paused() {
          await restored
          return base.autonomy.paused()
        },
        async setPaused(paused: boolean) {
          await restored
          await base.autonomy.setPaused(paused)
          await store.setPaused(paused === true)
        }
      },
      taskApp,
      setup,
      async init() {
        // Before anything can start: a paused autopilot stays paused.
        await restored
        await base.init()
        // What a crash or a quit in the middle of a command left behind, before the first run of this session needs its address.
        for (const projectId of await store.projectIds().catch(() => [] as string[])) await reapProject(projectId)
        timer = setInterval(() => void tick().catch(() => undefined), TICK_MS)
        timer.unref?.()
        void tick().catch(() => undefined)
      },
      shutdown() {
        if (timer) clearInterval(timer)
        timer = undefined
        stopListening()
        base.shutdown()
      }
    }
  })
}

export type AutopilotServices = ReturnType<typeof createAutopilotServices>
