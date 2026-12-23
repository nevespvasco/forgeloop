import { blockReason, reasonWithContext, BLOCKED_WORKTREE_DAYS } from '@autopilot/shared/failure'
import { runFailureCause, type Holds } from '@autopilot/shared/shared-cause'
import type { VerificationCategory } from '@shared/verification'
import { overlappingPaths } from '@autopilot/shared/evidence'
import { MAX_HANDLED_REVIEWS } from '@autopilot/shared/review-fix'
import { decideMerge } from '@autopilot/shared/merge-gate'
import { taskBase } from '@autopilot/shared/branch-guard'
import { recordSpend } from '@autopilot/shared/projection'
import { expectedBefore, mayMove, stateFor } from '@autopilot/shared/state-map'
import type { EditionProjectConfig, StateEvent, TaskRow } from '@autopilot/shared/types'
import { WRONG_BASE_PREFIX } from '@shared/base-check'
import { ADDRESS_IN_USE_MARK, NO_CHANGE_MARK, VERIFICATION_ERROR_PREFIX } from '@shared/autopilot-helpers'
import { decideResume, decideWaiting, isPrerequisite, prerequisiteId, prerequisiteTitle } from '@autopilot/shared/prerequisites'
import type { CheckName } from '@shared/base-checks'
import { cleanSteer, STEER_MAX_QUEUED } from '@shared/steer'
import { AppError } from '../../errors'
import type { BasePort, BaseRefusalReason, JudgePort, ManagerPort, PrerequisitePort, PullRequestPort, QuotaPort, ReviewFix, RunPort, SourceTask, TaskSourcePort, TaskStorePort, WorktreePort } from './ports'

/**
 * What happens to a task after its run starts (ADR-0095 to ADR-0097): the pull request, the checks, the fixes, the review gate,
 * the merge into the integration branch, and what is written back to the source. It ends at the merge: a merged task is never
 * followed again, and "in production" is the promotion check's business.
 */

const NOTHING_TO_WRITE_TO = 'This task is not running, so there is nothing to write to. It can be written to while it works, or when it is stopped.'
export const AGENT_SIGNATURE = '— written by Forgeloop Autopilot'
const DAY = 24 * 60 * 60 * 1000
/** How long a task may say `working` with a run that has already ended before the end is read from the run (a lost event). */
export const WORKING_RECOVER_AFTER_MS = 2 * 60 * 1000
/** Checks that are still pending after this long never finish by themselves (cancelled, waiting for a runner that does not exist): a person is asked. */
export const CHECKS_PENDING_LIMIT_MS = 6 * 60 * 60 * 1000
/** Failures to bring the integration branch in, in a row, before the task is blocked (a network error is not a reason to block on the first). */
export const UPDATE_BRANCH_ERROR_LIMIT = 10
/** How long the app is given to push the files of a fix that has ended before the next tick looks at the head again. */
export const FIX_PUSH_GRACE_MS = 5 * 60 * 1000

/** Fixes that fail to start in a row before the task is blocked. */
export const FIX_START_LIMIT = 3

/** Times a task may be started again from another base (ADR-0138). */
export const MAX_BASE_MOVES = 1

/** Why a reported base was not used, in fixed words (no model text, no branch the checks refused). */
const BASE_REFUSED: Record<BaseRefusalReason | 'moved' | 'unreadable', string> = {
  'not-found': 'the branch it names is not on this machine.',
  'is-integration': 'the branch it names is the integration branch itself.',
  'already-merged': 'the branch it names is already merged into the integration branch.',
  'nothing-missing': 'none of the files it names are missing here and present on that branch.',
  production: 'the branch it names is a production branch.',
  error: 'the branch could not be checked.',
  moved: 'the task was already started again from another branch once.',
  unreadable: 'its report could not be read.'
}

export interface LifecycleDeps {
  /** Where a failure every task shares holds the queue (ADR-0174). */
  holds?: Holds
  store: TaskStorePort
  source(projectId: string): TaskSourcePort | undefined
  pr: PullRequestPort
  judge: JudgePort
  quota: QuotaPort
  runs: RunPort
  worktrees: WorktreePort
  /** Only asked when the project switched `managerActs` on. */
  manager?: ManagerPort
  /** Checks a wrong base a run reported (ADR-0138). Without it, such a run blocks its task like any failure. */
  base?: BasePort
  /** What a run recorded about checks that fail on the base (ADR-0150). Without it a failure from the base blocks like any other. */
  prerequisites?: PrerequisitePort
  /** Follow-ups the run noted, to become tasks in the source. */
  followUps(runId: string): Promise<{ title: string; detail: string; reason?: string }[]>
  /** Why a finished run went nowhere, in plain words, from what the run recorded (no model). Never throws into the lifecycle. */
  explain?(runId: string): Promise<string | undefined>
  /** Something ended: look again for what fits now. */
  afterTerminal?(): void
  /** A check failed on a task's pull request: something that may repeat across tasks (ADR-0101). Never throws into the lifecycle. */
  onFailurePattern?(row: TaskRow, config: EditionProjectConfig, pattern: string): Promise<void>
  now?(): number
}

export interface Lifecycle {
  startHeld(row: TaskRow, reason: string): Promise<void>
  onPullRequestOpened(runId: string, pr: { repo: string; number: number; url: string }, needsPerson?: VerificationCategory[]): Promise<void>
  onRunFinished(runId: string, status: 'succeeded' | 'failed' | 'cancelled', error?: string): Promise<void>
  reconcile(): Promise<void>
  block(row: TaskRow, reason: string): Promise<void>
  stop(projectId: string, taskId: string): Promise<void>
  /**
   * A stopped task goes on. A `message` goes with it: to the run that is resumed, to the new run when the task starts again, or to the next
   * fix run when it has a pull request. One that nothing would read is refused with an `AppError`, and then nothing changed.
   */
  resume(projectId: string, taskId: string, message?: string): Promise<void>
  /** A person says the checks that fail on the base are known: the task that waits for them starts again without running them (ADR-0150). */
  acceptInherited(projectId: string, taskId: string): Promise<void>
  /** Writes to the task: to its run when it is going on; otherwise, to a stopped one, the message goes with the resume. */
  steer(projectId: string, taskId: string, message: string): Promise<void>
  sweep(): Promise<void>
}

const ref = (row: TaskRow): Pick<SourceTask, 'id' | 'ref'> | undefined => (row.ref ? { id: row.taskId, ref: row.ref } : undefined)

export function createLifecycle(deps: LifecycleDeps): Lifecycle {
  const now = deps.now ?? Date.now
  // The record of the checks is written by a fix run that finishes while a tick is working: a save never puts back an older copy of it.
  const save = async (row: TaskRow, patch: Partial<TaskRow>): Promise<TaskRow> => {
    const latest = (await deps.store.tasks(row.projectId)).find((t) => t.taskId === row.taskId)
    const evidence = latest?.evidence
    return deps.store.upsertTask({ ...row, ...(evidence ? { evidence } : {}), ...patch })
  }

  /** Moves the task in the source for an event, only if a person has not moved it since. Failures never stop the task. */
  const move = async (row: TaskRow, config: EditionProjectConfig, event: StateEvent): Promise<TaskRow> => {
    const target = stateFor(event, config.stateMap)
    const source = deps.source(row.projectId)
    const task = ref(row)
    if (!target || !source || !task) return row
    try {
      const current = await source.currentState(task)
      if (!mayMove(current, expectedBefore(event, config.stateMap, config.readyStates))) return row
      await source.moveTo(task, target)
      return await save(row, { agentState: target })
    } catch {
      /* the tracker is down or the state does not exist: the task carries on, the row keeps its last state */
      return row
    }
  }

  const say = async (row: TaskRow, text: string): Promise<void> => {
    const source = deps.source(row.projectId)
    const task = ref(row)
    if (!source || !task) return
    await source.comment(task, `${text}\n\n${AGENT_SIGNATURE}`).catch(() => undefined)
  }

  const byRun = async (runId: string): Promise<TaskRow | undefined> => (await deps.store.tasks()).find((r) => r.runId === runId || r.fixRunId === runId)

  async function block(row: TaskRow, reason: string): Promise<void> {
    const config = await deps.store.getConfig(row.projectId)
    for (const id of [row.runId, row.fixRunId]) if (id) await deps.runs.cancel(id).catch(() => undefined)
    const blocked = await save(row, { phase: 'blocked', reason: reason.slice(0, 500), blockedAt: now() })
    if (row.pullRequest) await deps.pr.markDraft(row.pullRequest.repo, row.pullRequest.number).catch(() => undefined)
    const moved = await move(blocked, config, 'blocked')
    await say(moved, `Blocked: ${reason}${row.pullRequest ? ' The work stays in a draft pull request.' : ''}`)
    deps.afterTerminal?.()
  }

  async function merged(row: TaskRow, config: EditionProjectConfig, sha: string | undefined): Promise<void> {
    const used = await deps.quota.used().catch(() => null)
    let spent: number | undefined
    if (used !== null && row.usedAtStart !== undefined && row.size && used >= row.usedAtStart) {
      spent = Math.min(1, used - row.usedAtStart)
      await deps.store.setHistory(recordSpend(await deps.store.history(), row.size, spent))
    }
    const done = await save(row, { phase: 'merged', mergedAt: now(), ...(sha ? { mergedSha: sha } : {}), ...(spent !== undefined ? { spent } : {}), reason: undefined })
    const moved = await move(done, config, 'merged-integration')
    await say(moved, `Merged into \`${config.integrationBranch}\`. It is ready to test there; promoting it further is up to you.`)
    await deps.worktrees.remove(moved).then(() => save(moved, { worktreeRemoved: true }), () => undefined)
    deps.afterTerminal?.()
  }

  /**
   * Puts a task back in the queue to start again from the beginning, with a new attempt (or the run manager would hand back the
   * finished run of the last one) and the source back in a ready state (intake only reads ready tasks).
   */
  async function requeue(row: TaskRow, patch: Partial<TaskRow>, reason?: string): Promise<TaskRow> {
    const queued = await save(row, { phase: 'queued', reason, blockedAt: undefined, runId: undefined, fixRunId: undefined, fixAttempts: 0, attempt: (row.attempt ?? 0) + 1, ...patch })
    const config = await deps.store.getConfig(row.projectId)
    const source = deps.source(row.projectId)
    const task = ref(queued)
    const ready = config.readyStates[0]
    if (source && task && ready) {
      const current = await source.currentState(task).catch(() => undefined)
      if (mayMove(current, [config.stateMap.taken, config.stateMap['pr-opened'], config.stateMap.blocked])) await source.moveTo(task, ready).catch(() => undefined)
    }
    deps.afterTerminal?.()
    return queued
  }

  /**
   * The implement step said the task's code is on another branch (ADR-0138). The claim is checked with the branch guard and git; a
   * branch that holds up starts the task again from there, once, without asking. Anything else blocks it with fixed words, and the
   * manager is not asked: its fixes keep the same base.
   */
  async function moveBase(row: TaskRow, runId: string, text: string): Promise<void> {
    const config = await deps.store.getConfig(row.projectId)
    const refuse = (why: keyof typeof BASE_REFUSED): Promise<void> => block(row, `${text} It was not started again from another branch: ${BASE_REFUSED[why]}`)
    if ((row.baseMoves ?? 0) >= MAX_BASE_MOVES) return refuse('moved')
    const report = await deps.base?.report(runId).catch(() => undefined)
    if (!report) return refuse('unreadable')
    const checked = await deps.base?.check(row.projectId, report, config).catch(() => ({ ok: false as const, why: 'error' as const }))
    if (!checked) return refuse('error')
    if (!checked.ok) return refuse(checked.why)
    // The work on the wrong base is thrown away: nothing was applied, and the new run cuts its own worktree.
    await deps.worktrees.remove(row).catch(() => undefined)
    const from = taskBase(row, config)
    const queued = await requeue(row, { baseBranch: checked.branch, baseMoves: (row.baseMoves ?? 0) + 1, worktreeRemoved: undefined }, `Started again from ${checked.branch}: the code this task changes is not on ${from} yet.`)
    await say(queued, `Started again from \`${checked.branch}\`: the code this task changes is not on \`${from}\` yet. The pull request will target \`${checked.branch}\`, and moves to \`${config.integrationBranch}\` once that branch has landed there.`)
  }

  /**
   * Starts one fix run and records it: for failing checks or for one review. A start that fails is tried again on the next look, but the
   * third failure in a row blocks the task.
   */
  async function startFix(row: TaskRow, headSha: string | undefined, attempts: number, config: EditionProjectConfig, start: () => Promise<{ runId: string }>, review: ReviewFix | undefined, kind: NonNullable<TaskRow['fixKind']> = review ? 'review' : 'checks'): Promise<void> {
    let runId: string
    try {
      runId = (await start()).runId
    } catch (error) {
      const errors = (row.fixStartErrors ?? 0) + 1
      const why = (error instanceof Error ? error.message : 'unknown error').slice(0, 300)
      if (errors >= FIX_START_LIMIT) {
        await block(row, `Could not start a fix: ${why}`)
        return
      }
      await save(row, { fixStartErrors: errors, reason: `Could not start a fix (${errors} of ${FIX_START_LIMIT}): ${why}` })
      return
    }
    const handled = review ? [...(row.handledReviews ?? []), review.id].slice(-MAX_HANDLED_REVIEWS) : row.handledReviews
    await save(row, {
      phase: 'waiting-checks', fixRunId: runId, fixKind: kind, fixCounts: { checks: 0, review: 0, merge: 0, ...row.fixCounts, [kind]: (row.fixCounts?.[kind] ?? 0) + 1 }, fixStartErrors: 0, fixAttempts: attempts + 1, fixHeadSha: headSha, fixFinished: false,
      messages: undefined, // this fix run has them
      ...(handled ? { handledReviews: handled } : {}),
      fixReview: review ? { id: review.id, comments: review.comments, ...(review.replyTo ? { replyTo: review.replyTo } : {}) } : undefined,
      reason: kind === 'merge' ? `Checking the change again after merging ${taskBase(row, config)} into it (attempt ${attempts + 1} of ${config.maxFixAttempts}).` : review ? `A fix run is working on a review (attempt ${attempts + 1} of ${config.maxFixAttempts}).` : `A fix run is working on the failing checks (attempt ${attempts + 1} of ${config.maxFixAttempts}).`
    })
  }

  /** The row's messages with one more; the oldest go past the cap, as in a run's own queue. */
  const withMessage = (row: TaskRow, text: string | undefined): Pick<TaskRow, 'messages'> | undefined =>
    text === undefined ? undefined : { messages: [...(row.messages ?? []), text].slice(-STEER_MAX_QUEUED) }

  /**
   * Why no fix run would read a message to this task's pull request, or `undefined` when one may. Writing never starts a run of its own, so
   * a pull request with nothing to fix refuses it. What cannot be read now, or is not known yet, is left to `checkPullRequest`.
   */
  async function unreadable(row: TaskRow, pr: NonNullable<TaskRow['pullRequest']>): Promise<string | undefined> {
    if (row.worktreeRemoved || !row.runId) return 'The message was not sent: the task\'s worktree was removed, so no fix run can start. Change the pull request by hand, or resume without a message to have it checked again.'
    const state = await deps.pr.state(pr.repo, pr.number).catch(() => undefined)
    if (!state) return undefined
    if (state.state !== 'open') return `The message was not sent: the pull request is already ${state.state}, so no fix run will read it.`
    if (state.checks === 'failure' || state.checks === 'pending') return undefined
    const review = await deps.pr.reviewState(pr.repo, pr.number).catch(() => undefined)
    if (review?.mergeable !== 'clean') return undefined
    const config = await deps.store.getConfig(row.projectId)
    const asked = await deps.pr.nextReviewFix(pr.repo, pr.number, row.handledReviews ?? [], config.reviewers).catch(() => 'unknown' as const)
    return asked ? undefined : 'The message was not sent: nothing is failing on the pull request, so no fix run is coming to read it. Leave it as a review on the pull request, which starts one, or resume without a message.'
  }

  /** Open pull requests of the same project that were opened before this one and change some of the same files. */
  async function olderOverlaps(row: TaskRow, paths: readonly string[]): Promise<{ task: string; files: string[] }[]> {
    const opened = (r: TaskRow): number => r.evidence?.[0]?.at ?? Number.MAX_SAFE_INTEGER
    const found: { task: string; files: string[] }[] = []
    for (const other of await deps.store.tasks(row.projectId)) {
      if (other.taskId === row.taskId || !other.pullRequest || (other.phase !== 'waiting-checks' && other.phase !== 'waiting-review')) continue
      if (opened(other) >= opened(row)) continue
      const files = overlappingPaths(paths, other.evidence?.[other.evidence.length - 1]?.paths ?? [])
      if (files.length > 0) found.push({ task: other.taskId, files })
    }
    return found
  }

  /**
   * A pull request stacked on the branch its task was moved to (ADR-0138) moves onto the integration branch once that branch has
   * landed: the host may have moved it already (the branch below was deleted after its merge), or the edition sets the base itself.
   * The base only ever becomes the integration branch. Until then nothing changes and the merge gate keeps refusing it.
   */
  async function landStackedBase(row: TaskRow, config: EditionProjectConfig): Promise<TaskRow> {
    const pr = row.pullRequest
    const below = row.baseBranch
    if (!pr || !below) return row
    const current = await deps.pr.reviewState(pr.repo, pr.number).catch(() => undefined)
    if (current?.baseBranch === config.integrationBranch) return save(row, { baseBranch: undefined })
    if (!(await deps.pr.baseLanded(pr.repo, below, config.integrationBranch).catch(() => false))) return row
    try {
      await deps.pr.retarget(pr.repo, pr.number, config)
    } catch (error) {
      return save(row, { reason: `Could not move the pull request onto ${config.integrationBranch}: ${error instanceof Error ? error.message : 'unknown error'}`.slice(0, 500) })
    }
    const moved = await save(row, { baseBranch: undefined, reason: undefined })
    await say(moved, `\`${below}\` has landed on \`${config.integrationBranch}\`, so the pull request now targets \`${config.integrationBranch}\`.`)
    return moved
  }

  async function checkPullRequest(row: TaskRow, config: EditionProjectConfig): Promise<void> {
    const pr = row.pullRequest
    if (!pr) return
    const state = await deps.pr.state(pr.repo, pr.number)
    if (state.state === 'merged') return merged(row, config, row.mergedSha)
    if (state.state === 'closed') return block(row, 'The pull request was closed without being merged.')
    if (row.baseBranch) row = await landStackedBase(row, config)

    if (state.checks === 'pending') {
      const since = row.pendingSince ?? now()
      if (now() - since >= CHECKS_PENDING_LIMIT_MS) return block(row, `The checks have been pending for ${Math.round(CHECKS_PENDING_LIMIT_MS / 3_600_000)} hours without finishing (a run that was cancelled, or one waiting for a runner that is not there). Look at them on GitHub, then resume.`)
      if (row.pendingSince === undefined || row.phase !== 'waiting-checks') await save(row, { phase: 'waiting-checks', pendingSince: since })
      return
    }
    if (row.pendingSince !== undefined) row = await save(row, { pendingSince: undefined })
    if (state.checks === 'failure') {
      const fixStatus = row.fixRunId ? await deps.runs.status(row.fixRunId) : undefined
      if (fixStatus === 'running') return
      // A fix that failed or was cancelled pushed nothing: the same commit is still red and cannot be fixed twice, so say so now
      // instead of failing to start a new one three times.
      if ((fixStatus === 'failed' || fixStatus === 'cancelled') && row.fixHeadSha && state.headSha === row.fixHeadSha)
        return block(row, `The fix run ${fixStatus === 'failed' ? 'failed' : 'was cancelled'} without changing the pull request, and its checks are still failing.`)
      // The app commits and pushes a fix's files after the run ends: until it says it is done, the head has not moved yet and that is no reason to start another.
      if (fixStatus === 'succeeded' && row.fixFinished === false && row.fixHeadSha && state.headSha === row.fixHeadSha && now() - row.updatedAt < FIX_PUSH_GRACE_MS) return
      // A fix that ended well and left the head as it was changed nothing the checks can see: the same red commit would only get another run.
      // The checks that fail are usually ones that only run on the server (an end-to-end suite, a rule the local commands do not have).
      if (fixStatus === 'succeeded' && row.fixFinished && row.fixHeadSha && state.headSha === row.fixHeadSha)
        return block(row, 'The fix run finished without changing the pull request, and its checks are still failing. They may be checks that only run on GitHub, which the local checks cannot reproduce: look at them and resume.')
      // The checks that failed on the base before the task started are red on its pull request too, whatever the task does: they wait for a
      // task that puts them right, once, before any fix is spent on them (ADR-0150).
      if (deps.prerequisites && row.runId && !isPrerequisite(row) && (row.resumes ?? 0) === 0 && (row.fixAttempts ?? 0) === 0) {
        const measured = await deps.prerequisites.measured(row.runId).catch(() => [] as CheckName[])
        if (measured.length > 0) return waitForPrerequisites(row, measured, 'The checks of the pull request fail.')
      }
      const attempts = row.fixAttempts ?? 0
      const verdict = blockReason({ fixAttempts: attempts, maxFixAttempts: config.maxFixAttempts, checksFailing: true, budgetExhausted: false, unansweredQuestion: false, missingEnvKeys: [], prodAccessNeeded: [] })
      if (verdict) return block(row, verdict.text)
      if (deps.onFailurePattern) for (const name of (state.failing ?? []).slice(0, 5)) await deps.onFailurePattern(row, config, `ci check failed: ${name}`).catch(() => undefined)
      await startFix(row, state.headSha, attempts, config, () => deps.pr.startFix(row), undefined)
      return
    }

    // Checks are green, or there are none (which the merge gate still refuses: nothing says the change works): it waits for a person.
    let current = row
    if (!row.reviewersRequested) {
      await deps.pr.requestReviewers(pr.repo, pr.number, config.reviewers).catch(() => undefined)
      current = await save(row, { phase: 'waiting-review', reviewersRequested: true, reason: config.mergeWithoutApproval ? 'Checking the pull request before it merges.' : 'Waiting for a review.' })
      current = await move(current, config, 'pr-opened')
    }
    // A fix is still being made (for a review or for checks that have since turned green): nothing is judged or merged under it.
    if (row.fixRunId && (await deps.runs.status(row.fixRunId)) === 'running') return
    const review = await deps.pr.reviewState(pr.repo, pr.number)
    // The pull request conflicts with the integration branch: bring the branch in, with a merge and not a rebase, and check the change again (ADR-0106).
    if (review.mergeable === 'conflicting') {
      const attempts = row.fixAttempts ?? 0
      if (attempts >= config.maxFixAttempts) return block(current, `The pull request still conflicts with ${taskBase(row, config)} after ${attempts} attempts.`)
      const updated = await deps.pr.updateBranch(current, config).catch((error: unknown) => ({ result: 'error' as const, why: error instanceof Error ? error.message : 'unknown error' }))
      if (updated.result === 'conflict') return block(current, `It conflicts with ${taskBase(row, config)} in ${(updated.files ?? []).slice(0, 10).join(', ') || 'some files'}. Resolve it by hand, then resume.`)
      if (updated.result === 'merged') return startFix(current, state.headSha, attempts, config, () => deps.pr.startMergeCheck(current), undefined, 'merge')
      // Nothing was brought in, and GitHub still says it conflicts (`current`), or the branch could not be fetched (`error`): without a count this
      // asks the remote again every minute for ever. `current` is an attempt like any other; an error has a longer limit, as a network error passes.
      if (updated.result === 'error') {
        const errors = (row.fixStartErrors ?? 0) + 1
        if (errors >= UPDATE_BRANCH_ERROR_LIMIT) return block(current, `Could not bring ${taskBase(row, config)} in after ${errors} tries: ${updated.why}`.slice(0, 500))
        await save(current, { phase: 'waiting-review', fixStartErrors: errors, reason: `Could not bring ${taskBase(row, config)} in: ${updated.why}`.slice(0, 500) })
        return
      }
      await save(current, { phase: 'waiting-review', fixAttempts: attempts + 1, reason: 'The pull request conflicts with the integration branch, and there was nothing to bring in. Resolve it by hand, then resume.' })
      return
    }
    // A submitted review that asks for work starts one fix run (ADR-0104). It counts as one attempt, like a fix for failing checks.
    let reviewsRead = true
    const asked = await deps.pr.nextReviewFix(pr.repo, pr.number, row.handledReviews ?? [], config.reviewers).catch(() => void (reviewsRead = false))
    if (asked) {
      const attempts = row.fixAttempts ?? 0
      if (attempts >= config.maxFixAttempts) return block(current, `Review comments still ask for changes after ${attempts} fix attempts.`)
      await startFix(current, state.headSha, attempts, config, () => deps.pr.startReviewFix(current, asked), asked)
      return
    }
    // A message was waiting for a fix run and none is needed any more: the pull request is not merged as if it had been read.
    if (row.messages?.length) {
      if (!reviewsRead || review.mergeable === 'unknown') return
      current = await save(current, { messages: undefined })
      return block(current, 'Nothing is failing on the pull request any more, so no fix run started and your message was not read. Leave it as a review on the pull request, which starts one, or resume to go on without it.')
    }
    // The checks and the review are read in two calls: if the head moved between them, the checks belong to another commit than the one
    // that would be merged, and the gate would judge the new commit on the old one's results.
    if (state.headSha && review.headSha && state.headSha !== review.headSha) {
      await save(current, { phase: 'waiting-checks', reason: 'The pull request has a new commit: waiting for its checks.' })
      return
    }
    // Another open pull request of this project that was opened first and touches the same files goes first (ADR-0106).
    const mine = (row.evidence ?? []).find((e) => e.sha === review.headSha)
    const waitsFor = mine ? await olderOverlaps(row, mine.paths) : []
    const base = { waitsFor, ...(row.needsPerson ? { needsPerson: row.needsPerson } : {}), headSha: review.headSha, evidence: mine, baseBranch: review.baseBranch, draft: review.draft, checks: state.checks, humanApproved: review.humanApproved, changesRequested: review.changesRequested, mergeable: review.mergeable, threads: review.threads }
    // The cheap conditions first: the TypeSafe question is only asked once nothing else stands in the way.
    const cheap = decideMerge({ ...base, comments: review.texts.map((t) => ({ id: t.id, verdict: 'clear' as const })) }, config)
    if (!cheap.allowed) {
      // A stacked pull request waits for the branch below it first: that is the reason a person needs to read (ADR-0138).
      const waiting = row.baseBranch ? `Waiting for ${row.baseBranch} to land on ${config.integrationBranch}: the pull request targets it until then. ` : ''
      await save(current, { phase: 'waiting-review', reason: `${waiting}${cheap.reasons.join(' ')}`.slice(0, 500) })
      return
    }
    const verdicts = review.texts.length ? await deps.judge.topics(review.texts).catch(() => ({})) : {}
    const input = { ...base, comments: review.texts.map((t) => ({ id: t.id, verdict: (verdicts as Record<string, 'clear' | 'pending' | 'unsure'>)[t.id] })) }
    const decision = decideMerge(input, config)
    if (!decision.allowed) {
      await save(current, { phase: 'waiting-review', reason: decision.reasons.join(' ').slice(0, 500) })
      return
    }
    // A trial (ADR-0165): everything was decided as for a real merge, and nothing is merged. The reason says so, for the person who reads the project's autonomy.
    if (config.mergeTrial) {
      await save(current, { phase: 'waiting-review', reason: `Trial: the gate would merge this pull request now (checks green${config.mergeWithoutApproval ? '' : ', approved'}, threads resolved). Merging is off for this project's trial.` })
      return
    }
    // A solo project (ADR-0112) merges with no approval, so a refusal from GitHub (a rule on the branch that asks for a review) is said in words.
    const refused = (why: string): string => `GitHub did not merge it${why ? `: ${why}` : ''}. If the branch "${config.integrationBranch}" asks for a review, switch that rule off for it on GitHub, or ask someone to approve.`.slice(0, 500)
    let result: Awaited<ReturnType<typeof deps.pr.merge>>
    try {
      result = await deps.pr.merge(pr.repo, pr.number, review.headSha, input, config)
    } catch (error) {
      if (!config.mergeWithoutApproval) throw error
      await save(current, { phase: 'waiting-review', reason: refused(error instanceof Error ? error.message : '') })
      return
    }
    // The merge commit is what the promotion check looks for later, not the head commit that was squashed.
    if (result.merged) await merged(current, config, result.sha ?? review.headSha)
    else if (config.mergeWithoutApproval) await save(current, { phase: 'waiting-review', reason: refused('') })
  }

  /**
   * The checks fail on the base itself (ADR-0150), so this task cannot make them pass. It waits for a task of the app's own that puts them
   * right (one per check, shared by every task that waits on the same check), and goes back to work by itself when that task is done.
   * Anything the rules do not allow blocks it and asks a person.
   */
  async function waitForPrerequisites(row: TaskRow, checks: CheckName[], text: string): Promise<void> {
    const rows = await deps.store.tasks(row.projectId)
    const decision = decideWaiting({ row, checks, rows })
    if (decision.kind === 'block') return block(row, `${text} ${decision.reason}`.slice(0, 500))
    for (const check of decision.create) {
      await deps.store.upsertTask({ projectId: row.projectId, taskId: prerequisiteId(check), title: prerequisiteTitle(check), phase: 'queued', size: 'S', prerequisite: { check }, scopeAsked: true, reason: `Made to put the ${check} check right on the integration branch, for ${row.taskId}.` })
    }
    const ids = checks.map(prerequisiteId)
    const waiting = await save(row, { phase: 'waiting-prerequisite', waitsFor: ids, waitedOn: checks, runId: row.runId, reason: `The ${checks.join(' and ')} ${checks.length === 1 ? 'check fails' : 'checks fail'} on the integration branch itself. A task to fix ${checks.length === 1 ? 'it' : 'them'} runs first; this one goes back to work when it is done.` })
    await say(waiting, `Waiting: the ${checks.join(' and ')} ${checks.length === 1 ? 'check fails' : 'checks fail'} on the integration branch before this task changes anything, so nothing here can make ${checks.length === 1 ? 'it' : 'them'} pass. The app made a task to put ${checks.length === 1 ? 'it' : 'them'} right; this one goes back to work by itself afterwards.`)
    deps.afterTerminal?.()
  }

  /** A task waiting for prerequisites: when they are done, or stuck, it goes back to work. A pull request that exists is brought up to date; otherwise it starts again on the new base. */
  async function checkWaiting(row: TaskRow): Promise<void> {
    const rows = await deps.store.tasks(row.projectId)
    const prerequisites = (row.waitsFor ?? []).map((id) => rows.find((r) => r.taskId === id && isPrerequisite(r)))
    const decision = decideResume({ row, prerequisites })
    if (decision.kind === 'wait') return
    if (decision.kind === 'block') return block(row, decision.reason)
    return goBack(row, decision.accepted)
  }

  /** A task that waited goes back to work. A pull request that is open stays and gets the base; otherwise the work starts again on the new base. */
  async function goBack(row: TaskRow, accepted: boolean): Promise<void> {
    const config = await deps.store.getConfig(row.projectId)
    const resumes = (row.resumes ?? 0) + 1
    const cleared = { waitsFor: undefined, waitedOn: undefined, resumes }
    const why = accepted
      ? 'A task to fix the base could not, or a person said so. This one starts again with those checks taken as failing on the base, and its pull request says so.'
      : 'The base was put right. This task starts again from it.'
    // A pull request that is open stays: the base is brought into it and its checks run again. Without one the work starts again, since
    // what it measured on the old base is not true any more.
    if (row.pullRequest && !accepted) {
      const updated = await deps.pr.updateBranch(row, config).catch(() => ({ result: 'current' as const }))
      const back = await save(row, { ...cleared, phase: 'waiting-checks', pendingSince: undefined, fixAttempts: 0, reason: 'The base was put right: waiting for the checks on the updated pull request.' })
      if (updated.result === 'merged') await startFix(back, undefined, 0, config, () => deps.pr.startMergeCheck(back), undefined, 'merge')
      await say(back, 'The base was put right, so this pull request was brought up to date and its checks run again.')
      return void deps.afterTerminal?.()
    }
    await deps.worktrees.remove(row).catch(() => undefined)
    const queued = await requeue(row, { ...cleared, worktreeRemoved: undefined, ...(accepted ? { acceptedInherited: row.waitedOn } : {}) }, why)
    await say(queued, why)
  }

  let reconciling: Promise<void> | undefined

  /**
   * A work run that ended while nobody was listening (the app was closed with it running, or an event was lost) leaves its task in
   * `working` for ever, and that holds a slot. After a short grace, so a run that just ended is left to the event that is on its way,
   * the end is read from the run itself and handled as if the event had arrived.
   */
  const recoverWorking = async (row: TaskRow): Promise<void> => {
    if (!row.runId || now() - row.updatedAt < WORKING_RECOVER_AFTER_MS) return
    const status = await deps.runs.status(row.runId).catch(() => undefined)
    if (status === 'succeeded' || status === 'failed' || status === 'cancelled') {
      // The row may be as old as the run's start, so the grace is counted from the run's end too: the event gets its chance first.
      const ending = await deps.runs.ending?.(row.runId).catch(() => undefined)
      if (ending?.at !== undefined && now() - ending.at < WORKING_RECOVER_AFTER_MS) return
      await api.onRunFinished(row.runId, status, status === 'failed' ? (ending?.error ?? 'The run ended while the app was not watching it (it was probably closed).') : undefined)
    } else if (status === 'unknown') await block(row, 'The run of this task is gone, so the work cannot go on. Resume starts it again.')
  }

  const reconcileOnce = async (): Promise<void> => {
    for (const listed of await deps.store.tasks()) {
      // The row is read again: checking an earlier one can take a while, and an event or a person may have changed this one since.
      const row = (await deps.store.tasks(listed.projectId)).find((t) => t.taskId === listed.taskId) ?? listed
      if (row.phase === 'working') {
        await recoverWorking(row).catch(() => undefined)
        continue
      }
      if (row.phase === 'waiting-prerequisite') {
        await checkWaiting(row).catch(() => undefined)
        continue
      }
      if (row.phase !== 'waiting-checks' && row.phase !== 'waiting-review') continue
      try {
        await checkPullRequest(row, await deps.store.getConfig(row.projectId))
      } catch (error) {
        await save(row, { reason: `Could not check the pull request: ${error instanceof Error ? error.message : 'unknown error'}`.slice(0, 500) })
      }
    }
  }

  const api: Lifecycle = {
    block,

    /** The task did not start for a cause that is not its own: it waits in the queue, and nothing is written to the tracker but its state. */
    async startHeld(row, reason) {
      // The same attempt again: no run was saved for this one.
      await requeue(row, { attempt: row.attempt, usedAtStart: undefined }, reason)
    },

    async onPullRequestOpened(runId, pr, needsPerson = []) {
      const row = await byRun(runId)
      if (!row || row.fixRunId === runId) return
      const config = await deps.store.getConfig(row.projectId)
      const next = await save(row, { phase: 'waiting-checks', pullRequest: { repo: pr.repo, number: pr.number }, pullRequestUrl: pr.url, needsPerson, messages: undefined, reason: undefined })
      await say(next, `Opened a pull request: ${pr.url}`)
      await move(next, config, 'pr-opened')
    },

    async onRunFinished(runId, status, error) {
      const row = await byRun(runId)
      if (!row) return
      if (row.fixRunId === runId && row.runId !== runId) {
        // This runs after the app has committed and pushed what the fix made (the services do it first), so "it changed nothing" can be said from now on.
        await save(row, { fixFinished: true, ...(status !== 'succeeded' ? { reason: `The fix run ${status === 'cancelled' ? 'was cancelled' : 'failed'}.` } : {}) })
        return
      }
      if (row.phase === 'paused' || row.phase === 'waiting-prerequisite') return
      if (status === 'cancelled') return void (await save(row, { phase: 'paused', reason: 'The run was cancelled.' }))
      if (status === 'failed') {
        // The reason the person reads carries the "why" as well as the engine's line (the task page shows nothing else).
        const text = reasonWithContext(error ?? 'The run failed.', await deps.explain?.(runId).catch(() => undefined))
        // The provider or a daily limit would fail the next task too: the queue waits, and this one stays where it stopped (ADR-0174).
        const shared = row.runId === runId && deps.holds && error && !error.startsWith(VERIFICATION_ERROR_PREFIX) ? runFailureCause(error) : undefined
        if (shared) {
          deps.holds?.set(shared, row.projectId, error ?? '')
          // Nothing to keep: the same task goes back to the queue and is the one that tries again, so no other one is used up.
          if (await deps.worktrees.discardUntouched?.(row).catch(() => false)) return void (await requeue(row, {}, text.slice(0, 500)))
          return void (await save(row, { phase: 'paused', held: true, reason: text.slice(0, 500) }))
        }
        // The manager gets one go per task, and only where the person allowed it (ADR-0120). Anything it cannot do is the old behaviour: blocked.
        // A wrong base is not a step the manager can fix: the task starts again from where its code is, or blocks (ADR-0138).
        if (error?.startsWith(WRONG_BASE_PREFIX) && row.runId === runId) return moveBase(row, runId, text)
        // A check that fails on the base itself is not the task's to fix, and the manager's retry would fail the same way (ADR-0150).
        if (row.runId === runId && deps.prerequisites && error?.startsWith(VERIFICATION_ERROR_PREFIX)) {
          const checks = await deps.prerequisites.blocking(runId).catch(() => [] as CheckName[])
          if (checks.length > 0) return waitForPrerequisites(row, checks, text)
        }
        // The checks that failed pass when run again, and nothing was changed: an unstable check failed the task, not the work. Once.
        if (row.runId === runId && deps.prerequisites && error?.startsWith(VERIFICATION_ERROR_PREFIX) && (row.flakyRetries ?? 0) < 1 && (await deps.prerequisites.passesAgain(runId).catch(() => false))) {
          const resumed = await deps.runs.resume(runId).catch(() => undefined)
          if (resumed) {
            const working = await save(row, { phase: 'working', runId: resumed.runId, flakyRetries: 1, reason: undefined, fixRunId: undefined, fixAttempts: 0 })
            return void (await say(working, 'The checks that failed pass when run again with nothing changed, so one of them is unstable. The work goes on and is checked again, once.'))
          }
        }
        // A check that could not start on a taken address, or that failed again on unchanged files: the engine already said in fixed
        // words that no change to the code helps, so the manager is not asked and nothing is retried (ADR-0169).
        if (error && (error.includes(ADDRESS_IN_USE_MARK) || error.includes(NO_CHANGE_MARK))) return block(row, text)
        const config = await deps.store.getConfig(row.projectId)
        if (!config.managerActs || !deps.manager || (row.managerFixes ?? 0) >= 1 || row.runId !== runId) return block(row, text)
        const answer = await deps.manager.onRunFailed(runId).catch(() => ({}) as { why?: string })
        if (!('started' in answer)) return block(row, `${text}${answer.why ? ` ${answer.why}` : ''}`)
        const working = await save(row, { phase: 'working', reason: undefined, runId: answer.started.runId, managerFixes: (row.managerFixes ?? 0) + 1 })
        return void (await say(working, `The run failed: ${text}\n\nThe manager's reading: ${answer.cause}.\n\nThe work goes on from where it stopped, once, with a fix. The details are in the run's history.`))
      }
      // The work run finished well: follow-ups become tasks, and a missing pull request is a problem.
      const found = await deps.followUps(runId).catch(() => [])
      const source = deps.source(row.projectId)
      const task = ref(row)
      const links: string[] = []
      if (source && task) {
        for (const f of found.slice(0, 5)) {
          const body = `${f.detail}${f.reason ? `\n\nWhy it is separate: ${f.reason}` : ''}\n\nFound while working on ${row.taskId} "${row.title}"${row.url ? ` (${row.url})` : ''}. ${AGENT_SIGNATURE}`
          const link = await source.createFollowUp(task, f.title, body).catch(() => undefined)
          if (link) links.push(link)
        }
      }
      const current = (await deps.store.tasks(row.projectId)).find((r) => r.taskId === row.taskId) ?? row
      if (links.length) await save(current, { followUps: links })
      if (!current.pullRequest) await block(current, 'The run finished without opening a pull request.')
    },

    // Two passes never overlap (the timer and "evaluate now" both call it): a second call waits for the first and gets its answer.
    // Two at once would each read the same row, and the one that saved last would put an older copy over the other's work.
    reconcile() {
      reconciling ??= reconcileOnce().finally(() => {
        reconciling = undefined
      })
      return reconciling
    },

    async stop(projectId, taskId) {
      const row = (await deps.store.tasks(projectId)).find((r) => r.taskId === taskId)
      if (!row) return
      for (const id of [row.runId, row.fixRunId]) if (id) await deps.runs.cancel(id).catch(() => undefined)
      const stopped = await save(row, { phase: 'paused', reason: 'Stopped by you.' })
      await say(stopped, 'Autopilot was stopped by a person on this task. It stays where it is until it is resumed.')
    },

    async steer(projectId, taskId, message) {
      const row = (await deps.store.tasks(projectId)).find((r) => r.taskId === taskId)
      if (!row) throw new AppError('This task is not known.', 'not-found')
      if (row.phase === 'working' && row.runId) return deps.runs.steer(row.runId, message)
      if (row.phase === 'paused' || row.phase === 'blocked') return api.resume(projectId, taskId, message)
      throw new AppError(NOTHING_TO_WRITE_TO, 'invalid')
    },

    async acceptInherited(projectId, taskId) {
      const row = (await deps.store.tasks(projectId)).find((r) => r.taskId === taskId)
      if (!row || row.phase !== 'waiting-prerequisite' || !row.waitedOn?.length) return
      await goBack(row, true)
    },

    async resume(projectId, taskId, message) {
      let row = (await deps.store.tasks(projectId)).find((r) => r.taskId === taskId)
      const text = message === undefined ? undefined : cleanSteer(message)
      if (message !== undefined && text === undefined) throw new AppError('The message is empty.', 'invalid')
      if (!row || (row.phase !== 'paused' && row.phase !== 'blocked' && row.phase !== 'waiting-prerequisite')) {
        if (text === undefined) return
        throw row ? new AppError(NOTHING_TO_WRITE_TO, 'invalid') : new AppError('This task is not known.', 'not-found')
      }
      // A message nothing would read is refused before anything changes.
      if (text !== undefined && row.pullRequest && row.phase !== 'waiting-prerequisite') {
        const why = await unreadable(row, row.pullRequest)
        if (why) throw new AppError(why, 'invalid')
      }
      const told = withMessage(row, text)
      // A person's press on a task that waits for the base starts it again now, on the base as it is, and gives it its resumes back (ADR-0150).
      if (row.phase === 'waiting-prerequisite') {
        await deps.worktrees.remove(row).catch(() => undefined)
        return void (await requeue(row, { waitsFor: undefined, waitedOn: undefined, resumes: 0, worktreeRemoved: undefined, ...told }, 'Started again by a person, on the base as it is now.'))
      }
      // A person's press gives the task its automatic resumes back (ADR-0150).
      if (row.resumes) row = await save(row, { resumes: 0 })
      // A task with a pull request is checked again (its fixes are runs of their own, one per commit).
      if (row.pullRequest) {
        // Blocking made the pull request a draft, and the merge gate refuses a draft: it is made ready again, or the task would wait for ever.
        if (row.phase === 'blocked') await deps.pr.markReady(row.pullRequest.repo, row.pullRequest.number).catch(() => undefined)
        await save(row, { phase: 'waiting-checks', reason: undefined, blockedAt: undefined, fixRunId: undefined, fixAttempts: 0, fixStartErrors: 0, fixFinished: undefined, fixHeadSha: undefined, pendingSince: undefined, ...told })
        return void deps.afterTerminal?.()
      }
      // One without goes on where its run stopped (ADR-0113): the steps and rounds that finished are kept, the work stays in its worktree.
      // That needs the run, and the worktree it worked in; without them the task goes back in the queue and starts again.
      const stopped = row.runId ? await deps.runs.status(row.runId).catch(() => 'unknown' as const) : 'unknown'
      // A run that stopped on a wrong base did nothing to go on from: resuming it would only ask the same question on the same base.
      // It starts again instead, and a person's press gives it its move back (ADR-0138).
      const wrongBase = row.runId && stopped === 'failed' ? await deps.base?.report(row.runId).catch(() => undefined) : undefined
      if (wrongBase) {
        await deps.worktrees.remove(row).catch(() => undefined)
        return void (await requeue(row, { baseMoves: 0, ...told }, 'Started again from the beginning: the last run stopped because the code was on another branch.'))
      }
      if (!row.runId || row.worktreeRemoved || (stopped !== 'failed' && stopped !== 'cancelled')) {
        const why = row.runId && row.worktreeRemoved ? 'Its worktree was removed, so the task starts again from the beginning.' : undefined
        // A new attempt gets a new request id, or the run manager would hand back the finished run of the last one (the task would then
        // wait for ever for an end that has already been seen). The source goes back to a ready state too: intake only reads ready tasks.
        return void (await requeue(row, { ...told }, why))
      }
      // A refusal (the daily limits, a worktree that is gone) leaves the task as it is and tells the person why.
      const resumed = await deps.runs.resume(row.runId, text)
      // The resumed run has the message; the row keeps it for a run that would have to start from the beginning before the pull request opens.
      // A warning about a failure resumed again and again stays on the task while it works: it is the only place a task note shows it.
      const working = await save(row, { phase: 'working', held: undefined, reason: resumed.warning?.slice(0, 500), blockedAt: undefined, runId: resumed.runId, fixRunId: undefined, fixAttempts: 0, ...told })
      const config = await deps.store.getConfig(row.projectId)
      const source = deps.source(row.projectId)
      const task = ref(working)
      const taken = stateFor('taken', config.stateMap)
      if (source && task && taken) {
        // Back to "taken" from where the agent put it when it blocked (or from ready, if a person sent it back); anywhere else a person has the last word.
        const current = await source.currentState(task).catch(() => undefined)
        if (mayMove(current, [stateFor('blocked', config.stateMap), ...config.readyStates])) {
          await source.moveTo(task, taken).then(() => save(working, { agentState: taken }), () => undefined)
        }
      }
      await say(working, `Resumed: the work goes on${resumed.from ? ` from ${resumed.from}` : ' where it stopped'}.${resumed.warning ? `\n\n${resumed.warning}` : ''}`)
    },

    /** Worktrees of blocked tasks are kept for a week so the work can be looked at, then removed. */
    async sweep() {
      for (const row of await deps.store.tasks()) {
        if (row.phase !== 'blocked' || row.worktreeRemoved || !row.blockedAt || now() - row.blockedAt < BLOCKED_WORKTREE_DAYS * DAY) continue
        await deps.worktrees.remove(row).then(() => save(row, { worktreeRemoved: true }), () => undefined)
      }
    }
  }
  return api
}
