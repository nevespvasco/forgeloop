import type { CheckName } from '@shared/base-checks'
import type { WorkItemRef } from '@shared/domain'
import type { TopicVerdict } from '@autopilot/shared/merge-gate'
import type { EditionProjectConfig, TaskRow, TaskSize } from '@autopilot/shared/types'

/**
 * What the edition's logic needs from the outside, as small interfaces (ADR-0093). The scheduler, the lifecycle and the promotion
 * check are written against these, so they are tested with fakes and wired to the real services in one place (`services.ts`).
 */

/** A task as the source gave it. The text is hostile: it feeds `{{item}}` and a TypeSafe question, never a command. */
export interface SourceTask {
  id: string
  ref: WorkItemRef
  title: string
  url: string
  text: string
  /** The task's labels or tags in its tracker, as written there. Hostile text: only compared against fixed names, never put in a prompt. */
  labels?: string[]
}

export interface TaskSourcePort {
  /** Ready tasks assigned to the person, most important first. */
  listReady(): Promise<SourceTask[]>
  currentState(task: Pick<SourceTask, 'id' | 'ref'>): Promise<string>
  /**
   * The task a link in `task` names (ADR-0139), found in the same source, and its state now. `undefined` when this source cannot look
   * a link up (then nothing is checked); `{ found: false }` when it can and there is no such task. Reads only.
   */
  resolveDependency?(task: Pick<SourceTask, 'id' | 'ref'>, name: string): Promise<{ found: false } | { found: true; id: string; state: string; /** What to call it to the person, when the name is only a key. */ title?: string } | undefined>
  /**
   * What the tracker itself records as blocking this task (a Linear "blocked by" relation, a Notion relation property), as names
   * `resolveDependency` understands. They are added to the ones written in the text. A source that has none, or fails to answer,
   * says `[]`: a relation that cannot be read must not hold back every task of the project.
   */
  declaredDependencies?(task: Pick<SourceTask, 'id' | 'ref'>): Promise<string[]>
  moveTo(task: Pick<SourceTask, 'id' | 'ref'>, state: string): Promise<void>
  comment(task: Pick<SourceTask, 'id' | 'ref'>, body: string): Promise<void>
  /** A new task linked to this one. Returns its link. */
  createFollowUp(task: Pick<SourceTask, 'id' | 'ref'>, title: string, body: string): Promise<string | undefined>
}

export interface JudgePort {
  /** How big a task is. Any doubt or failure answers `L`: the cautious size. */
  sizeOf(task: SourceTask): Promise<TaskSize>
  /** Whether each review text still asks for something. A missing answer counts as `unsure`. */
  topics(texts: readonly { id: string; text: string }[]): Promise<Record<string, TopicVerdict>>
}

export interface QuotaPort {
  /** What is left of the tightest window, 0..1, or `null` when no provider reports one. */
  remaining(): Promise<number | null>
  /** When that window resets, if known. */
  resetAt(): Promise<number | undefined>
  /** A monotonic reading of how much of the window has been used, to measure what a task cost between two readings. */
  used(): Promise<number | null>
}

export interface StartTaskInput {
  projectId: string
  config: EditionProjectConfig
  task: SourceTask
  size: TaskSize
  /** Set when the task is one the app made to put this check of the base right (ADR-0150). */
  prerequisite?: CheckName
  /** Checks that fail on the base and were taken as inherited: the run does not run them (ADR-0150). */
  acceptedChecks?: CheckName[]
  /** Facts the app checked before the start, in fixed wording (what the task depends on and its state). They go into the run, never from the task's text. */
  notes?: string[]
  /** Which start of this task it is (0 the first). It is part of the request id, so a task that went back in the queue gets a new run. */
  attempt?: number
  /** The branch to start from when it is not the integration branch (ADR-0139). Already checked with git and the branch guard. */
  baseBranch?: string
  /** What a person wrote to the task while it was stopped: the step that does the work reads it, as data. */
  messages?: string[]
}

export interface RunPort {
  start(input: StartTaskInput): Promise<{ runId: string }>
  /** A new run from a failed or cancelled one, going on where it stopped (ADR-0113). `from` says where it goes on ("verify, round 5"), in words for the person. */
  resume(runId: string, message?: string): Promise<{ runId: string; from?: string; warning?: string }>
  /** Writes to a run that is going on: the next model step reads it once, as data. Refuses a run that is not going on. */
  steer(runId: string, message: string): Promise<void>
  cancel(runId: string): Promise<void>
  status(runId: string): Promise<'running' | 'succeeded' | 'failed' | 'cancelled' | 'paused' | 'unknown'>
  /** When a run ended and what it said, for an end that no event told us about. */
  ending?(runId: string): Promise<{ at?: number; error?: string } | undefined>
}

/**
 * The manager for a task whose run failed (ADR-0120). `started` is a run that goes on with a fix; `why` is what a person needs to know
 * when it did not start one. It never throws into the lifecycle and never starts more than one fix for a failure.
 */
export interface ManagerPort {
  /** `cause` is one of the fixed cause labels, never the model's own words: it is posted to the task's tracker. */
  onRunFailed(runId: string): Promise<{ started: { runId: string }; cause: string } | { why?: string }>
}

/**
 * What a run recorded about checks that fail on the base itself (ADR-0150), read from the stored run and never from the task text.
 * Never throws into the lifecycle: nothing readable is `[]`.
 */
export interface PrerequisitePort {
  /** Checks that fail on the base and that the task cannot make pass (the verification said so): a failed run waits for a task to fix them. */
  blocking(runId: string): Promise<CheckName[]>
  /** Every check that was failing on the base when the run started, fixed names. */
  measured(runId: string): Promise<CheckName[]>
  /**
   * Whether the checks the task failed on in its last round now pass when run again, once, in its worktree with nothing changed: an
   * unstable check failed it, not the work. `false` on any doubt.
   */
  passesAgain(runId: string): Promise<boolean>
}

export interface PullRequestState {
  state: 'open' | 'merged' | 'closed'
  checks: 'success' | 'failure' | 'pending' | 'none'
  /** Names of the checks that failed, when known. */
  failing?: string[]
  /** The commit the checks ran on. */
  headSha?: string
  url?: string
}

export interface ReviewFix {
  id: string
  comments: number
  report: string
  /** The first inline comment, to answer in its thread. */
  replyTo?: number
}

export interface PullRequestPort {
  state(repo: string, number: number): Promise<PullRequestState>
  reviewState(repo: string, number: number): Promise<{
    baseBranch: string
    headSha: string
    draft: boolean
    mergeable: 'clean' | 'conflicting' | 'unknown'
    humanApproved: boolean
    changesRequested: boolean
    threads: { id: string; resolved: boolean }[]
    texts: { id: string; text: string }[]
  }>
  requestReviewers(repo: string, number: number, reviewers: EditionProjectConfig['reviewers']): Promise<void>
  merge(repo: string, number: number, headSha: string, input: import('@autopilot/shared/merge-gate').MergeInput, config: EditionProjectConfig): Promise<{ merged: boolean; /** The commit the merge made on the base branch. */ sha?: string }>
  markDraft(repo: string, number: number): Promise<void>
  /** Undoes `markDraft` when a blocked task is resumed (without it the merge gate refuses a draft for ever). */
  markReady(repo: string, number: number): Promise<void>
  /**
   * Whether every commit of `base` is on the integration branch, as the host sees it (ADR-0139). `false` on any doubt: a branch that
   * was squash-merged and kept never answers yes, and its pull request waits until that branch is deleted and the host moves it.
   */
  baseLanded(repo: string, base: string, integration: string): Promise<boolean>
  /** Sets a stacked pull request's base to the integration branch (ADR-0139). Never another branch. */
  retarget(repo: string, number: number, config: EditionProjectConfig): Promise<void>
  /** Starts a fix run for failing checks, in the worktree of the task. Like every fix run, its first step reads the row's `messages`. */
  startFix(row: TaskRow): Promise<{ runId: string }>
  /**
   * The oldest submitted review that may start a fix (ADR-0104): written by a person the project asked, or who can push; it asks for
   * changes or comments on code; not in `handled`. `report` is the run input, already capped, defused and fenced.
   */
  nextReviewFix(repo: string, number: number, handled: readonly string[], reviewers: EditionProjectConfig['reviewers']): Promise<ReviewFix | undefined>
  /**
   * Brings the integration branch into the task's branch in its worktree (a merge, never a rebase). A merge that conflicts is undone
   * and names the files. Nothing is pushed here.
   */
  updateBranch(row: TaskRow, config: EditionProjectConfig): Promise<{ result: 'current' | 'merged' | 'conflict'; files?: string[] }>
  /** Starts a run that checks the change again after a merge, in the worktree of the task; its push is the merge commit. */
  startMergeCheck(row: TaskRow): Promise<{ runId: string }>
  /** Starts the fix run for that review, in the worktree of the task. */
  startReviewFix(row: TaskRow, review: ReviewFix): Promise<{ runId: string }>
}

/** Why a reported base was not used (ADR-0139). Fixed words, so the lifecycle can say them on a tracker. */
export type BaseRefusalReason = 'not-found' | 'is-integration' | 'already-merged' | 'nothing-missing' | 'production' | 'error'

/** A wrong base a task's run reported, and the git checks of it (ADR-0139). Never throws into the lifecycle. */
export interface BasePort {
  /** The report the run's implement step left, checked for shape only. */
  report(runId: string): Promise<import('@shared/base-check').BaseReport | undefined>
  /** Whether the reported branch may be the task's base: the branch guard, then git with what is on this machine (no fetch). */
  check(projectId: string, report: import('@shared/base-check').BaseReport, config: EditionProjectConfig): Promise<{ ok: true; branch: string } | { ok: false; why: BaseRefusalReason }>
}

export interface WorktreePort {
  /** Removes a failed run's worktree and branch, only when it left nothing behind (ADR-0174); false when there is work to keep. */
  discardUntouched?(row: TaskRow): Promise<boolean>
  /** Removes the task's worktree. Never the project folder. */
  remove(row: TaskRow): Promise<void>
}

export interface TaskStorePort {
  getConfig(projectId: string): Promise<EditionProjectConfig>
  tasks(projectId?: string): Promise<TaskRow[]>
  upsertTask(row: Omit<TaskRow, 'updatedAt'> & { updatedAt?: number }): Promise<TaskRow>
  history(): Promise<import('@autopilot/shared/projection').SizeHistory>
  setHistory(history: import('@autopilot/shared/projection').SizeHistory): Promise<void>
  projectIds(): Promise<string[]>
  cursor(projectId: string): Promise<string | undefined>
  setCursor(projectId: string, value: string): Promise<void>
}
