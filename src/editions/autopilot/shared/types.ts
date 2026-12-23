import type { WorkItemRef } from '@shared/domain'
import type { CheckName } from '@shared/base-checks'
import type { VerificationCategory } from '@shared/verification'
import type { Evidence, GateRule } from './evidence'

/**
 * The vocabulary of the Autopilot edition (ADR-0093). Plain types, no Zod: the edition's renderer imports this file.
 * The core validates what comes from disk or from the UI with `config.ts` before it is used.
 */

export type TaskSize = 'S' | 'M' | 'L' | 'XL'
export const TASK_SIZES: readonly TaskSize[] = ['S', 'M', 'L', 'XL']

/** Where a project's tasks come from: exactly one source per project. */
export type TaskSource =
  /** The board is the one chosen in Settings → Integrations; these say whose tasks and which property holds the state. */
  | { kind: 'notion'; assigneeProperty?: string; assigneeUserId?: string; statusProperty?: string }
  | { kind: 'linear'; teamKey?: string }
  /** A folder of notes in a local Obsidian vault (ADR-0109). Only the status line of a note is ever rewritten. */
  | { kind: 'obsidian'; vaultId?: string; folder?: string; statusField: string; assigneeField?: string; assigneeValue?: string }

/**
 * Where the follow-ups a run notes become new tasks (ADR-0136). `same` (or no value) is the tool the task came from, as before. Another
 * tool only receives new tasks: reading, moving and commenting stay with the source. A new task is never ready and never assigned.
 */
export type FollowUpTarget =
  | { kind: 'same' }
  /** A new page in the board database chosen in Settings → Integrations → Notion. */
  | { kind: 'notion' }
  /** A new issue in this Linear team, not linked to the original (it lives in another tool). */
  | { kind: 'linear'; teamKey?: string }
  /** A new note in this folder of a vault listed in Settings: no status, no assignee (ADR-0109). */
  | { kind: 'obsidian'; vaultId?: string; folder?: string }

/** What happened to a task that can move it to another state of the source. */
export type StateEvent = 'taken' | 'pr-opened' | 'merged-integration' | 'promoted' | 'blocked'
export const STATE_EVENTS: readonly StateEvent[] = ['taken', 'pr-opened', 'merged-integration', 'promoted', 'blocked']

/** The source's own state names for each event, set by the person in the project's setup. An event without a name moves nothing. */
export type StateMap = Partial<Record<StateEvent, string>>

/** The signal that something reached production. Read-only: the edition never acts on a production branch. */
export type PromotionSignal =
  | { kind: 'none' }
  | { kind: 'deployment'; environment: string }
  | { kind: 'release' }
  | { kind: 'branch'; branch: string }

export interface EditionProjectConfig {
  enabled: boolean
  source: TaskSource
  /** Where new tasks (the follow-ups a run notes) are written. Unset means the source itself. */
  followUpTarget?: FollowUpTarget
  /** Ready tasks: the source's own state names that mean "take this one". */
  readyStates: string[]
  stateMap: StateMap
  /** Where work lands. Worktrees start from it, pull requests target it, merges happen into it. */
  integrationBranch: string
  /** Never the target of a push, a pull request or a merge. */
  prodBranches: string[]
  promotion: PromotionSignal
  reviewers: { users: string[]; teams: string[] }
  /** Fix runs for failing checks before the task is blocked. */
  maxFixAttempts: number
  /** Tasks in progress at once in this project. `null` is no limit. */
  maxActiveTasks: number | null
  /** The part of the allowance kept for fixes and comments of pull requests already open. */
  reserveFraction: number
  maxSubagents: number
  /** `owner/repo@<40 hex commit>` entries a factory may import skills from. */
  skillRepos: string[]
  /** Write a skill from a failure that repeats in three tasks, and propose it as a pull request to the integration branch. Off by default (ADR-0101). */
  learnSkills: boolean
  /** The merge needs a record of the checks on the latest commit (ADR-0105). On by default; the record can only be asked for more, never less. */
  requireEvidence: boolean
  /**
   * Solo projects (ADR-0112): the merge does not wait for a person's Approve, because the author of a pull request cannot approve it on GitHub.
   * Everything else in the gate still holds, and the record of the checks on the latest commit is then always required. Off by default.
   */
  mergeWithoutApproval: boolean
  /** Trial (ADR-0165): the gate decides as always and says what it would do, but the pull request is never merged. Off by default. */
  mergeTrial: boolean
  /** When a change touches the UI and no end-to-end spec covers it, run the whole end-to-end script once per task (ADR-0167). Off by default: it is slow. */
  e2eWholeSuite: boolean
  /**
   * When a task's run fails, the manager (ADR-0119) finds the cause and, for a failure a model step can take feedback on, resumes that
   * run once with the fix, before the task is blocked. One fix per task; a second failure blocks as before. Off by default (ADR-0120).
   */
  managerActs: boolean
  /** Let the model choose extra review categories. Off by default: the checks come from the project, the task coverage, the code review, rules and the diff. */
  modelChecks: boolean
  /** Plan on the strong tier, then build on the middle one (ADR-0159). Off by default: the strong tier builds. Only tasks of size M and L. */
  planThenBuild: boolean
  /** Ways of working that are not measured yet (ADR-0171). Every one is off unless the person switches it on. */
  experiments: EditionExperiments
  /** A notice, never a stop, every so many tokens and minutes a task has used (0 switches that part off). */
  notify: { enabled: boolean; everyTokens: number; everyMinutes: number }
  /** Extra rules that only tighten the gate: when the change touches a path, that category must have passed on the latest commit. */
  gateRules: GateRule[]
  /** Host and domain fragments that mark an environment value as production (`prod.example.com`). */
  prodHosts: string[]
  /** Keys the person chose to give a different value on the worktree (the values live in the secret store). */
  envOverrides: string[]
  /** Keys the person allowed to carry a production value into a worktree. */
  prodKeyExceptions: string[]
  /**
   * The project's own test scripts a task may run while it works (ADR-0151), by script name. Found from `package.json` by what each script is;
   * `block` takes a found one away, `allow` adds one that exists there. Both empty: only what was found. Not an export field (machine-local).
   */
  testScripts: { allow: string[]; block: string[] }
  /**
   * How to start the project's web app, to run a task's worktree on a press (ADR-0134): a command line run as a program with arguments,
   * never a shell, and an address on this computer. Not used by runs. Unset until the person saves one.
   */
  app?: { command: string; url: string }
}

export const DEFAULT_PROD_BRANCHES = ['main', 'master', 'production', 'prod'] as const

export function defaultProjectConfig(): EditionProjectConfig {
  return {
    enabled: false,
    source: { kind: 'linear' },
    readyStates: [],
    stateMap: {},
    integrationBranch: 'develop',
    prodBranches: [...DEFAULT_PROD_BRANCHES],
    promotion: { kind: 'none' },
    reviewers: { users: [], teams: [] },
    maxFixAttempts: 5,
    maxActiveTasks: 1,
    reserveFraction: 0.2,
    maxSubagents: 2,
    skillRepos: [],
    learnSkills: false,
    requireEvidence: true,
    mergeWithoutApproval: false,
    mergeTrial: false,
    e2eWholeSuite: false,
    managerActs: false,
    modelChecks: false,
    planThenBuild: false,
    experiments: { leanReviewers: false, lowEffortBuild: false, testMap: false, freeSlotWhileChecking: false },
    notify: { enabled: true, everyTokens: 1_000_000, everyMinutes: 15 },
    gateRules: [],
    prodHosts: [],
    envOverrides: [],
    prodKeyExceptions: [],
    testScripts: { allow: [], block: [] }
  }
}

export interface EditionExperiments {
  /** Reviewers get none of the project's skills: a smaller fixed prompt in every review call. */
  leanReviewers: boolean
  /** The step that builds the change runs at low effort. */
  lowEffortBuild: boolean
  /** The step that builds is told which existing tests import which files. */
  testMap: boolean
  /** A task that only waits for its pull request's checks holds no slot. */
  freeSlotWhileChecking: boolean
}

/** What the edition remembers about one task, over its whole life. */
export type TaskPhase =
  | 'queued'
  | 'working'
  | 'waiting-checks'
  | 'waiting-review'
  | 'merged'
  | 'promoted'
  | 'blocked'
  | 'paused'
  /** Waits for a task that puts a failing check of the base right (ADR-0150). It goes back to work by itself. */
  | 'waiting-prerequisite'

export interface TaskRow {
  projectId: string
  /** Stable id in the source (`LIN-123`, a Notion page id). */
  taskId: string
  title: string
  /** Where to find the task in its source, to move it or comment on it. */
  ref?: WorkItemRef
  /** The task's https link in its source, when it has one: a follow-up written to another tool points back to it. */
  url?: string
  phase: TaskPhase
  size?: TaskSize
  /** The source's state name the agent last put the task in. */
  agentState?: string
  runId?: string
  /** How many times the task went back in the queue to start again: part of the request id its run starts with, so the new run is a new run. */
  attempt?: number
  /** The fix run for failing checks, while there is one. */
  fixRunId?: string
  pullRequest?: { repo: string; number: number }
  pullRequestUrl?: string
  /** Fix runs started so far for failing checks. */
  fixAttempts?: number
  /** Times the manager resumed this task's run with a fix (ADR-0120). Never more than one. */
  managerFixes?: number
  /** What was checked on each commit of the pull request, newest last (ADR-0105). */
  evidence?: Evidence[]
  /** The checks a last review disagreed with (ADR-0176): the app never merges this task's pull request. A fix run does not clear it. */
  needsPerson?: VerificationCategory[]
  /** How many fix runs the task has had, by what they were for. Counts only (ADR-0108). */
  fixCounts?: { checks: number; review: number; merge: number }
  /** What the current fix run is for. A `merge` run checks the change again after the base branch was merged in, and its push is the merge commit. */
  fixKind?: 'checks' | 'review' | 'merge'
  /** Reviews a fix run was started for, so one review never starts two (oldest dropped past a cap). */
  handledReviews?: string[]
  /** The review the current fix run answers: what to say in its thread when the fix is pushed. */
  fixReview?: { id: string; comments: number; replyTo?: number }
  /** Set once the app has finished with the current fix run (committed and pushed what it could): only then can "it changed nothing" be said. */
  fixFinished?: boolean
  /** Since when the checks have been pending, so checks that never finish end the wait. */
  pendingSince?: number
  /** The pull request's head commit when the current fix run started: a fix that ends with the same head changed nothing. */
  fixHeadSha?: string
  /** Fixes that could not even start in a row; at three the task is blocked. */
  fixStartErrors?: number
  /** Links of the follow-up tasks the agent created in the source. */
  followUps?: string[]
  /** What the task cost, as a fraction of the window, once it finished (feeds the projection). */
  spent?: number
  /** The reading of the window when the task started, to measure `spent`. */
  usedAtStart?: number
  reviewersRequested?: boolean
  /** The commit the merge produced, and when: how promotion to production is recognised later. */
  mergedSha?: string
  mergedAt?: number
  blockedAt?: number
  /** The worktree has been removed. */
  worktreeRemoved?: boolean
  /**
   * The branch this task's work starts from and its pull request targets, when it is not the integration branch: set only after the
   * git checks accepted a wrong base the implement step reported, and cleared once that branch has landed (ADR-0138).
   */
  baseBranch?: string
  /** Times the task was started again from another base. Never more than one. */
  baseMoves?: number
  /** The person was asked what a conceptual task should produce (`conceptualScope`); asked once, so a Resume goes ahead. */
  scopeAsked?: boolean
  /** Set on a task the app made to put a check of the base right (ADR-0150): the fixed name of the check. Such a task has no source of its own. */
  prerequisite?: { check: CheckName }
  /** The ids of the prerequisite tasks this task waits for. */
  waitsFor?: string[]
  /** The checks that failed on the base when this task stopped, in fixed names; read when it resumes. */
  waitedOn?: CheckName[]
  /** Times the task went back to work by itself after waiting. Never more than three (a person's Resume starts again from zero). */
  resumes?: number
  /** Times a failed verification was put right by running the failing checks again and finding them passing (an unstable check). Never more than one. */
  flakyRetries?: number
  /** The task goes on with these base failures taken as inherited: it opens its pull request with a note instead of waiting again. */
  acceptedInherited?: CheckName[]
  /** Paused by a cause every task shares (ADR-0174), not by a person. */
  held?: boolean
  /**
   * What a person wrote to the task while it was stopped, cleaned and capped (`shared/steer.ts`, ADR-0129). Before there is a pull request it
   * is kept until one opens, since every start from the beginning reads it again; with one, it waits for the next fix run, which takes it.
   */
  messages?: string[]
  /** Why it is blocked or paused, in words for the person. */
  reason?: string
  updatedAt: number
}
