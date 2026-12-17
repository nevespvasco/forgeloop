/**
 * A wrong base, reported by the step that implements a task (ADR-0138).
 *
 * Autopilot cuts a task's worktree from the integration branch. When the code the task is about only exists on another branch, the
 * implement step says so in one fenced block whose info string is `base-check`, holding a JSON object:
 *   { "branch": "feature/x", "missing": ["web/src/pages/HomePage.tsx"] }
 * Everything in it is model output, so it is hostile: shapes are checked by hand, sizes are capped, control characters removed, and
 * paths must be plain relative paths. The report is only a claim: the app checks it with git before anything uses the branch.
 * Browser-safe and free of Zod, so the engine and the mock read a block the same way.
 */
import { fencedBlocks } from './questions'
import { isSafeRelativePath, normalizeRelativePath } from './paths'

export const MAX_BASE_CHECK_PATHS = 20
export const MAX_BASE_CHECK_PATH_CHARS = 300
export const MAX_BASE_CHECK_BRANCH_CHARS = 200

/** The first words of a run's error when it stopped on a wrong base. The lifecycle reads the report from the run, never from this text. */
export const WRONG_BASE_PREFIX = 'Wrong base'
export const WRONG_BASE_ERROR = `${WRONG_BASE_PREFIX}: the implement step reports that the code this task changes is not on this branch, so it stopped before changing anything.`

/** What to tell the implement step. Appended after rendering, never templated. */
export const BASE_CHECK_RULE =
  'Before you change anything, check that the code this task is about is on the branch you are working on. ' +
  'If it is not, because it only exists on another branch that has not been merged here yet, do not write or propose any file. ' +
  'Answer with one short sentence and one fenced code block whose info string is `base-check`, holding a JSON object: ' +
  `{"branch": "the branch the code is on, without the remote name", "missing": ["at most ${MAX_BASE_CHECK_PATHS} paths, relative to the project, that the task needs and that are missing here"]}. ` +
  'Name only a branch you saw in this repository. When the code is here, write no `base-check` block. ' +
  'A branch that already does this task itself (another attempt at the same change, made by someone else) is not a wrong base: ' +
  'it is not the code the task is about, so never name it and never copy from it; build the task here from what this branch has.'

export interface BaseReport {
  /** The branch the model named. Not checked yet: never use it before the git checks accept it. */
  branch: string
  /** Relative paths the model said are missing on the base. At least one. */
  missing: string[]
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g

/**
 * A branch name that may be shown and passed to git as one argument. Git still validates it (`check-ref-format`) before use;
 * this only refuses what can never be a branch the report meant: an option, a range, a reflog step, `HEAD`, spaces.
 */
export function plausibleBranchName(name: string): boolean {
  if (!name || name.length > MAX_BASE_CHECK_BRANCH_CHARS) return false
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.lock')) return false
  if (name === 'HEAD' || name === '@' || name.includes('@{') || name.includes('..') || name.includes('//')) return false
  return /^[A-Za-z0-9._/-]+$/.test(name)
}

/** `origin/feature/x` and `refs/remotes/origin/feature/x` name the branch `feature/x`; anything else stays as written. */
function bareBranch(name: string): string {
  return name.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\/[^/]+\//, '').replace(/^origin\//, '')
}

function checkReport(value: unknown): BaseReport | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  if (typeof raw.branch !== 'string') return undefined
  const branch = bareBranch(raw.branch.replace(CONTROL, '').trim())
  if (!plausibleBranchName(branch)) return undefined
  const list = Array.isArray(raw.missing) ? raw.missing : []
  const missing: string[] = []
  for (const entry of list.slice(0, MAX_BASE_CHECK_PATHS * 5)) {
    if (missing.length >= MAX_BASE_CHECK_PATHS) break
    if (typeof entry !== 'string') continue
    const path = normalizeRelativePath(entry.replace(CONTROL, ''))
    if (path.length > MAX_BASE_CHECK_PATH_CHARS || !isSafeRelativePath(path) || missing.includes(path)) continue
    missing.push(path)
  }
  return missing.length > 0 ? { branch, missing } : undefined
}

/** The report in the last well-formed `base-check` block of a model's answer, or undefined when there is none that holds up. */
export function parseBaseCheck(output: string): BaseReport | undefined {
  const blocks = fencedBlocks(output, 'base-check')
  for (let n = blocks.length - 1; n >= 0; n--) {
    let parsed: unknown
    try {
      parsed = JSON.parse((blocks[n] as { body: string }).body)
    } catch {
      continue
    }
    const report = checkReport(parsed)
    if (report) return report
  }
  return undefined
}

/**
 * Whether a step reads the rule and may stop the run on a report: only a model step flagged `reportsBase`, only in an Autopilot run
 * (an exported factory never stops an attended run), and only in the first pass of a loop (a report after slices were built is
 * another problem). Shared by the engine and the mock.
 */
export function readsBase(step: { reportsBase?: boolean }, trigger: string | undefined, iteration: number | undefined): boolean {
  return step.reportsBase === true && trigger === 'autopilot' && (iteration === undefined || iteration === 1)
}
