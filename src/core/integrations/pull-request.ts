import { createHash } from 'node:crypto'
import type { PullRequestOutcome, PullRequestPlan, Run, Step } from '@shared/domain'
import { PR_TITLE_LIMIT, branchNameFor, itemLabel } from '@shared/workspace-helpers'
import { REPO_PATTERN } from '@shared/ci-helpers'
import { parseBuildPlan } from '@shared/build-plan'
import { followUpsOf, inertInline, isOpenFollowUp } from '@shared/follow-ups'
import { BASE_CHECKS_ID, CHECK_NAMES, parseMeasure } from '@shared/base-checks'
import { CHANGED_SPECS_ID, safeSpecPath } from '@shared/changed-specs'
import { beforeStartNotes, mergePremises } from '@shared/premises'
import { REMEMBERED_PASS_PREFIX, VERIFICATION_CATEGORIES, VERIFICATION_LABEL, parseVerificationVerdict, type VerificationCategory } from '@shared/verification'
import { stripArtifacts } from '@shared/artifacts'
import { scanFences } from '@shared/fences'
import { AppError } from '../errors'
import { gitBranchExists, gitBranchTip, gitCommit, gitCommitsAhead, gitCreateBranch, gitPendingFiles, gitPush, gitRepoOfFolder } from '../git'
import type { GithubClient } from './github'
import { PR_BODY_LIMIT } from './pr-description-publish'

/**
 * Opening a pull request from a run (ADR-0033). `prepare` works out, from the run and the project folder, exactly what
 * would be written; the user approves that plan; `open` checks that nothing moved since and then writes it. Neither
 * function takes a branch, a repository, a file list or text from the renderer.
 */

export interface PullRequestDeps {
  github: Pick<GithubClient, 'defaultBranch' | 'findOpenPr' | 'createPullRequest'>
  /** Throws when GitHub is switched off or has no credential, with a message that says how to fix it. */
  requireEnabled(): Promise<void>
  /**
   * After a pull request is open (ADR-0039): follow its checks when the app-wide switches allow it. Resolves to what
   * was set up, or undefined when nothing was (switch off, GitHub not watching). Never throws into the run.
   */
  followChecks?(input: { repo: string; number: number; autoFix: boolean; factoryId: string }): Promise<{ autoFix: boolean; factoryId: string } | undefined>
  /** Tests only: accept local paths as remotes. */
  allowLocalRemote?: boolean
}

export interface PrepareInput {
  run: Run
  step: Step
  title: string
  body: string
}

const footer = (runId: string) => `\n\n_Opened by Forgeloop · run ${runId}_`

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32)

function projectOf(run: Run): string {
  const path = run.factory.context.projectPath
  if (!path) throw new AppError('Opening a pull request needs a project folder. Choose one in Setup → Project.', 'config')
  return path
}

/**
 * What the task coverage found in the change that nobody asked for, from the last coverage review that finished. A warning for the
 * person who reads the pull request, never a failure. Built from the stored run, and only ever shown as inert code spans.
 */
export function addedBeyondTheTask(run: Run): string[] {
  const last = [...run.stepRuns].reverse().find((s) => s.stepId === 'acceptance' && s.status === 'succeeded')
  return last ? (parseVerificationVerdict(last.output, 'acceptance').warnings ?? []).slice(0, 10) : []
}

/** What the reviewers saw and did not count as a finding, each from its last review that finished (ADR-0176). Only ever shown as inert code spans. */
export function knownIssuesOf(run: Run): string[] {
  const found = VERIFICATION_CATEGORIES.flatMap((category) => {
    const last = [...run.stepRuns].reverse().find((s) => s.stepId === category && s.status === 'succeeded' && s.kind !== 'command' && s.kind !== 'device')
    return last ? (parseVerificationVerdict(last.output, category).notes ?? []) : []
  })
  return [...new Set(found)].slice(0, 12)
}

/** What a person has to decide before this pull request merges (ADR-0176), from the engine's record of how the verification ended. */
export function heldForPerson(run: Run): { category: VerificationCategory; findings: string[] }[] {
  return [...run.stepRuns].reverse().find((s) => s.loopEnd?.reason === 'held')?.loopEnd?.held ?? []
}

/**
 * The choices the plan made where the task left something open (ADR-0159), from the stored run: said so a person can confirm or change
 * them. Model text, capped and cleaned by `parseBuildPlan`, and only ever shown as inert code spans. Never a failure, and nothing waits on it.
 */
export function decisionsOfRun(run: Run): string[] {
  const plan = [...run.stepRuns].reverse().find((s) => s.stepId === 'plan' && s.status === 'succeeded')
  return plan ? parseBuildPlan(plan.output ?? '').decisions : []
}

/**
 * What the work stood on, from the stored run (ADR-0139): the notes the app wrote before the start (what the task depends on and the state
 * of it) and what the readers could not confirm in the project. Only ever shown as inert code spans, and never a failure: it tells the
 * person who reads the pull request what was assumed.
 */
export function premisesOfRun(run: Run): string[] {
  const readers = run.stepRuns.filter((s) => /^explore_\d+$/.test(s.stepId) && s.status === 'succeeded').map((s) => s.output ?? '')
  const found = mergePremises(readers)
  return [
    ...beforeStartNotes(run.factory.description ?? ''),
    ...found.missing.map((m) => `Not found in the project: ${m}`),
    ...found.ambiguous.map((a) => `Could mean more than one thing here: ${a}`)
  ].slice(0, 12)
}

/**
 * The checks that were already failing on the base when the task started (ADR-0150), from the measurement the run made before it changed
 * anything. Only fixed words, check names and counts: nothing the checks printed gets in.
 */
export function checksFailingOnTheBase(run: Run): string[] {
  const measured = [...run.stepRuns].reverse().find((s) => s.stepId === BASE_CHECKS_ID && s.status === 'succeeded')
  const m = measured ? parseMeasure(measured.output, run.factory.context.projectPath) : undefined
  if (!m) return []
  return CHECK_NAMES.filter((name) => (m.codes[name] ?? 0) !== 0).map((name) => {
    const files = name === 'format' || name === 'lint' ? m.files[name]?.length : undefined
    return `\`${name}\` already failed on the base branch before this task${files ? ` (${files} ${files === 1 ? 'file' : 'files'})` : ''}.`
  })
}

/**
 * The project's checks as the app last ran them on the change (ADR-0153), from the last `baseline` measurement of the verification (or of
 * a slice). Only fixed words, check names and the measured outcome: nothing the checks or a model printed gets in. A check that already
 * failed on the base says so, since it does not count against the change (ADR-0150).
 */
export function checksTheAppRan(run: Run): string[] {
  const last = [...run.stepRuns].reverse().find((s) => (s.stepId === 'baseline' || s.stepId === 'slice-check') && s.status === 'succeeded')
  const now = last ? parseMeasure(last.output, run.factory.context.projectPath) : undefined
  if (!now) return []
  const measured = run.stepRuns.find((s) => s.stepId === BASE_CHECKS_ID && s.status === 'succeeded')
  const base = measured ? parseMeasure(measured.output, run.factory.context.projectPath) : undefined
  return CHECK_NAMES.filter((name) => now.codes[name] !== undefined).map((name) => {
    if (now.codes[name] === 0) return `\`${name}\`: passed`
    return (base?.codes[name] ?? 0) !== 0 ? `\`${name}\`: failed, as it already did on the base branch` : `\`${name}\`: failed`
  })
}

/** Fenced blocks the app reads from a model's answer: they are for the app, not for the person who reads the pull request. */
const MACHINE_BLOCKS = new Set(['verification', 'verification-plan', 'base-check', 'premises', 'followups', 'questions'])

/**
 * A model's answer as a description (ADR-0153): a proposed file becomes one line naming it, and the blocks the app reads are taken out.
 * Ordinary code samples stay.
 */
export function describedText(text: string): string {
  const stripped = stripArtifacts(text)
  const blocks = scanFences(stripped).filter((b) => MACHINE_BLOCKS.has(b.info.toLowerCase()))
  if (blocks.length === 0) return stripped
  const lines = stripped.split('\n')
  const drop = new Set(blocks.flatMap((b) => Array.from({ length: b.end - b.start + 1 }, (_, i) => b.start + i)))
  return lines.filter((_, i) => !drop.has(i)).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

const COMMIT_BODY_LIMIT = 1200
/** A line git or a host would read as a trailer (`Co-authored-by:`, `Signed-off-by:`): never taken from model text. */
const TRAILER_LINE = /^\s*[A-Za-z][\w-]*-by\s*:/

/**
 * A commit message that says why, not only what (ADR-0153): the title, a blank line, then the first paragraph of the description the
 * person sees in the plan. Control characters go, the paragraph is capped and only plain prose is kept (a heading, list or fence starts
 * nothing). It reaches git as one argument, never through a shell.
 */
export function commitMessageFor(title: string, description: string): string {
  const paragraph = description
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .find((p) => p.length > 0 && !/^(?:#|[-*+] |\d+\. |```|>|\|)/.test(p))
  // eslint-disable-next-line no-control-regex
  const clean = (paragraph ?? '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .split('\n')
    .filter((line) => !TRAILER_LINE.test(line))
    .join('\n')
    .trim()
  if (!clean) return title
  const body = clean.length > COMMIT_BODY_LIMIT ? `${clean.slice(0, COMMIT_BODY_LIMIT - 1).trimEnd()}…` : clean
  return `${title}\n\n${body}`
}

/**
 * The end-to-end specs the app itself ran on the last round of the change (ADR-0156), from the stored run: each path checked again and
 * shown as a code span, the result in fixed words from the recorded exit code. Nothing the specs printed gets in. Empty when the run has
 * no such step or its last round touched no spec. A last round that did not run them again because no file had changed (ADR-0172) is
 * looked past: the round before holds the result.
 */
export function changedSpecsRun(run: Run): string[] {
  const last = [...run.stepRuns].reverse().find((s) => s.stepId === CHANGED_SPECS_ID && (s.status === 'succeeded' || s.status === 'failed' || (s.status === 'skipped' && !s.skipReason?.startsWith(REMEMBERED_PASS_PREFIX))))
  if (!last || last.status === 'skipped') return []
  const specs = (last.specs ?? []).map(safeSpecPath).filter((p): p is string => !!p)
  if (specs.length === 0) return []
  const result =
    last.status !== 'succeeded' ? 'did not finish' : last.exitCode === 0 ? 'passed' : typeof last.exitCode === 'number' ? `failed (exit code ${last.exitCode})` : 'did not finish'
  return [`Result: ${result}.`, ...specs.map((p) => `\`${p}\``)]
}

export function createPullRequestService(deps: PullRequestDeps) {
  const { github } = deps

  async function prepare({ run, step, title: rawTitle, body: rawBody }: PrepareInput): Promise<PullRequestPlan> {
    await deps.requireEnabled()
    const projectPath = projectOf(run)
    const config = step.pullRequest ?? { writer: 'template' as const, draft: true }

    // A title can come from a tracker: an at sign before a name would notify that person, so it is split from the name.
    const title = rawTitle.replace(/\s+/g, ' ').replace(/@(?=[\w-])/g, '@\u200b').trim().slice(0, PR_TITLE_LIMIT)
    if (!title) throw new AppError('The pull request has no title. Give the step a title, or have the model start its answer with one.', 'invalid')
    const text = describedText(rawBody.trim())
    // What the steps before this one left for later (ADR-0084): built from the stored run, titles as code spans so they cannot mention or link.
    const left = followUpsOf(run).filter(isOpenFollowUp)
    const leftForLater = left.length > 0 ? `\n\n### Left for later\n\n${left.map((f) => `- ${inertInline(f.title)}`).join('\n')}` : ''
    const extras = addedBeyondTheTask(run).map(inertInline).filter(Boolean)
    const beyond = extras.length > 0 ? `\n\n### Added beyond the task\n\nThe task coverage found these in the change, and the task did not ask for them. They did not block it.\n\n${extras.map((e) => `- ${e}`).join('\n')}` : ''
    const issues = knownIssuesOf(run).map(inertInline).filter(Boolean)
    const known = issues.length > 0 ? `\n\n### Known issues\n\nReviewers noted these when they last read the change. They did not block it.\n\n${issues.map((e) => `- ${e}`).join('\n')}` : ''
    const waiting = heldForPerson(run).flatMap((h) => h.findings.slice(0, 5).map((f) => `- ${VERIFICATION_LABEL[h.category]}: ${inertInline(f)}`)).slice(0, 15)
    const held = waiting.length > 0 ? `### Needs a person before it merges\n\nEvery check had passed, and then a last review disagreed. Forgeloop does not merge this pull request: read these and decide.\n\n${waiting.join('\n')}\n\n` : ''
    const ran = checksTheAppRan(run)
    const checks = ran.length > 0 ? `\n\n### Checks the app ran\n\nThe project's own checks on the final change, run by Forgeloop, not reported by the model.\n\n${ran.map((e) => `- ${e}`).join('\n')}` : ''
    const onTheBase = checksFailingOnTheBase(run)
    const inherited = onTheBase.length > 0 ? `\n\n### Checks that were already failing\n\nMeasured on the base branch before the task changed anything. They are not counted against this change.\n\n${onTheBase.map((e) => `- ${e}`).join('\n')}` : ''
    const ranSpecs = changedSpecsRun(run)
    const specs = ranSpecs.length > 0 ? `\n\n### End-to-end specs run by Forgeloop\n\nThe specs this change adds or changes, run by the app on the final change, not by the author. ${ranSpecs[0]}\n\n${ranSpecs.slice(1).map((e) => `- ${e}`).join('\n')}` : ''
    const premises = premisesOfRun(run).map(inertInline).filter(Boolean)
    const stood = premises.length > 0 ? `### What this stood on\n\nChecked before the work started. Read this before the rest: it says what was assumed.\n\n${premises.map((e) => `- ${e}`).join('\n')}\n\n` : ''
    const chosen = decisionsOfRun(run).map(inertInline).filter(Boolean)
    const decisions = chosen.length > 0 ? `\n\n### Decisions to confirm\n\nThe task left these open. The plan chose the way that keeps what exists and sends the least; change them if you want otherwise.\n\n${chosen.map((e) => `- ${e}`).join('\n')}` : ''
    const room = PR_BODY_LIMIT - footer(run.id).length - leftForLater.length - beyond.length - checks.length - specs.length - inherited.length - stood.length - decisions.length - known.length - held.length
    const body = `${held}${stood}${text.length > room ? `${text.slice(0, room - 40).trimEnd()}\n\n… (cut to fit a pull request description)` : text}${decisions}${checks}${specs}${known}${beyond}${inherited}${leftForLater}${footer(run.id)}`

    // The repository: the item the run started from, else wherever the project's own remote points.
    const origin = run.origin?.ref
    const fromFolder = await gitRepoOfFolder(projectPath, deps.allowLocalRemote)
    const repo = origin?.source === 'github' ? origin.repo : fromFolder?.repo
    if (!repo || !REPO_PATTERN.test(repo))
      throw new AppError('Cannot tell which GitHub repository this is: the project has no remote that points at one.', 'config')

    const base = config.base?.trim() || run.workspace?.base || (await github.defaultBranch(repo))
    const pending = await gitPendingFiles(projectPath)

    const explicit = config.branch?.trim()
    if (explicit) {
      if (!(await gitBranchExists(projectPath, explicit))) throw new AppError(`There is no local branch "${explicit}" to push.`, 'not-found')
      if (explicit === base) throw new AppError(`"${explicit}" is the branch the pull request would merge into.`, 'invalid')
      const ahead = await gitCommitsAhead(projectPath, base, explicit)
      if (!ahead) throw new AppError(`"${explicit}" has no commits that "${base}" lacks, so there is nothing to open a pull request for.`, 'invalid')
      return {
        repo, head: explicit, base, title, body, draft: config.draft, files: [], commit: false, createBranch: false, commitsAhead: ahead,
        digest: sha256(`${explicit}:${(await gitBranchTip(projectPath, explicit)) ?? ''}`)
      }
    }

    const current = pending.branch
    if (!current) throw new AppError('The project is not on a branch (detached HEAD), so there is no branch to open a pull request from.', 'invalid')
    const onBase = current === base
    const head = onBase
      ? branchNameFor(run.factory.workspace?.branchPattern, { factory: run.factory.name, run: run.id, item: itemLabel(run.origin) })
      : current
    if (onBase && (await gitBranchExists(projectPath, head))) throw new AppError(`The branch "${head}" already exists. Pick another branch pattern or switch to it.`, 'invalid')
    const ahead = await gitCommitsAhead(projectPath, base, current)
    if (pending.files.length === 0 && !ahead)
      throw new AppError('There is nothing to open a pull request for: the run changed no files and the branch has no new commits.', 'invalid')
    const message = commitMessageFor(title, text)
    return {
      repo, head, base, title, body, draft: config.draft, files: pending.files, commit: pending.files.length > 0, createBranch: onBase,
      ...(message !== title ? { commitMessage: message } : {}),
      ...(ahead !== undefined ? { commitsAhead: ahead } : {}), digest: pending.digest
    }
  }

  async function open({ run, step, plan, signal }: { run: Run; step?: Step; plan: PullRequestPlan; signal: AbortSignal }): Promise<PullRequestOutcome> {
    await deps.requireEnabled()
    const projectPath = projectOf(run)
    if (!REPO_PATTERN.test(plan.repo)) throw new AppError('That is not a valid repository name.', 'invalid')

    // Nothing is written unless the folder is exactly as it was when the plan was approved.
    const stale = new AppError('The project changed after the pull request was approved, so nothing was written. Run the step again.', 'invalid')
    if (plan.commit || plan.createBranch) {
      if ((await gitPendingFiles(projectPath)).digest !== plan.digest) throw stale
    } else if (sha256(`${plan.head}:${(await gitBranchTip(projectPath, plan.head)) ?? ''}`) !== plan.digest) throw stale
    signal.throwIfAborted()

    if (plan.createBranch) await gitCreateBranch(projectPath, plan.head)
    let commit: PullRequestOutcome['commit']
    if (plan.commit) {
      const files = plan.files.map((f) => f.path)
      const message = plan.commitMessage ?? plan.title
      const { sha } = await gitCommit({ projectPath, message, files })
      commit = { sha, files, message }
    }
    signal.throwIfAborted()

    const pushed = await gitPush({
      projectPath, branch: plan.head, repo: plan.repo,
      requireCheckedOut: plan.commit || plan.createBranch,
      ...(deps.allowLocalRemote ? { allowLocalRemote: true } : {})
    })
    signal.throwIfAborted()

    const existing = await github.findOpenPr(plan.repo, plan.head)
    const made = existing ?? (await github.createPullRequest(plan.repo, { title: plan.title, head: plan.head, base: plan.base, body: plan.body, draft: plan.draft }))
    // Following is a convenience: the pull request exists, so a failure here must not fail the step.
    const after = step?.pullRequest?.afterOpen
    let followed: PullRequestOutcome['followed']
    if (after?.follow && deps.followChecks) {
      followed = await deps
        .followChecks({ repo: plan.repo, number: made.number, autoFix: after.autoFix === true, factoryId: after.fixFactoryId?.trim() || run.factory.id })
        .catch(() => undefined)
    }
    return {
      ...(commit ? { commit } : {}),
      ...(followed ? { followed } : {}),
      push: { remote: pushed.remote, branch: pushed.branch, repo: plan.repo, sha: pushed.sha },
      result: { number: made.number, url: made.url, existing: !!existing }
    }
  }

  return { prepare, open }
}

export type PullRequestService = ReturnType<typeof createPullRequestService>
