import { CHECK_NAMES, MECHANICAL_CHECKS, type CheckName } from '@shared/base-checks'
import type { TaskRow } from './types'

/**
 * Prerequisite tasks (ADR-0150): when a check fails on the base itself, the task that needs it passing waits for a task of its own that
 * puts it right, instead of blocking. Everything here is a pure decision over task rows, in fixed words: nothing a model or a check
 * printed becomes a title, a reason or an id.
 */

/** Times one task goes back to work after waiting, whatever it waited for. At the next impediment it is blocked and a person is asked. */
export const MAX_RESUMES = 3
/** Prerequisites that are not done yet, per project. */
export const MAX_OPEN_PREREQUISITES = 3

export const PREREQUISITE_PREFIX = 'PREREQ-'
export const PREREQUISITE_LABEL = 'autopilot:prerequisite'

export const isPrerequisite = (row: Pick<TaskRow, 'prerequisite'>): boolean => row.prerequisite !== undefined
export const prerequisiteId = (check: CheckName): string => `${PREREQUISITE_PREFIX}${check}`
/** A check a formatter or fixer puts right by writing files. */
export const isMechanical = (check: CheckName): boolean => MECHANICAL_CHECKS.includes(check)

/** The check names in a stored list, fixed names only: anything else is dropped. */
export const knownChecks = (names: readonly string[]): CheckName[] => CHECK_NAMES.filter((n) => names.includes(n))

/** What the prerequisite's run is told to do: a fixed sentence per kind of check, not longer than a task title. */
export function prerequisiteTitle(check: CheckName): string {
  return isMechanical(check)
    ? `Make the ${check} check pass on the integration branch: run the project's own ${check === 'format' ? 'formatter' : 'fixer'} on the files it names, change nothing else, and leave instruction files, CI configuration and lockfiles alone`
    : `Make the ${check} check pass on the integration branch: find why it fails there and fix that cause with the smallest change, without weakening or skipping any test or check`
}

export type PrerequisiteState = 'open' | 'done' | 'stuck'

/** Where a prerequisite stands: merged or promoted is done, blocked is stuck (it was tried twice), anything else is going on. */
export function stateOf(row: Pick<TaskRow, 'phase'> | undefined): PrerequisiteState {
  if (!row) return 'stuck'
  if (row.phase === 'merged' || row.phase === 'promoted') return 'done'
  return row.phase === 'blocked' ? 'stuck' : 'open'
}

export type WaitDecision =
  | { kind: 'wait'; create: CheckName[]; reuse: CheckName[] }
  | { kind: 'block'; reason: string }

/**
 * A task failed because these checks fail on the base. Waits for a prerequisite per check, reusing one that is already open; blocks
 * (and so asks a person) when the task is itself a prerequisite, has resumed too often, or the project already has too many open.
 */
export function decideWaiting(input: { row: Pick<TaskRow, 'prerequisite' | 'resumes'>; checks: readonly CheckName[]; rows: readonly TaskRow[] }): WaitDecision {
  const { row, checks, rows } = input
  if (checks.length === 0) return { kind: 'block', reason: 'The checks that fail on the base could not be told apart, so nothing was made to fix them.' }
  if (isPrerequisite(row)) return { kind: 'block', reason: 'This task fixes the base and its own check still fails: a task to fix the base does not make another.' }
  if ((row.resumes ?? 0) >= MAX_RESUMES)
    return { kind: 'block', reason: `This task went back to work ${MAX_RESUMES} times after waiting and still meets an impediment from the base (${checks.join(', ')}). It needs a person.` }
  const open = rows.filter((r) => isPrerequisite(r) && stateOf(r) === 'open')
  const reuse = checks.filter((c) => open.some((r) => r.taskId === prerequisiteId(c)))
  const create = checks.filter((c) => !reuse.includes(c))
  if (open.length + create.length > MAX_OPEN_PREREQUISITES)
    return { kind: 'block', reason: `${MAX_OPEN_PREREQUISITES} tasks to fix the base are already open in this project. This task waits for a person.` }
  return { kind: 'wait', create, reuse }
}

export type ResumeDecision = { kind: 'wait' } | { kind: 'resume'; accepted: boolean } | { kind: 'block'; reason: string }

/**
 * A task waits for prerequisites. All done: it goes back to work. One stuck: it goes back to work with the failure taken as inherited
 * (it finishes and opens its pull request with a note; the merge gate still wants green checks). Otherwise it keeps waiting.
 * At the limit of resumes it is blocked instead.
 */
export function decideResume(input: { row: Pick<TaskRow, 'waitsFor' | 'resumes'>; prerequisites: readonly (TaskRow | undefined)[] }): ResumeDecision {
  const states = input.prerequisites.map(stateOf)
  if (states.length === 0 || states.includes('open')) return { kind: 'wait' }
  if ((input.row.resumes ?? 0) >= MAX_RESUMES) return { kind: 'block', reason: `This task went back to work ${MAX_RESUMES} times after waiting for a task to fix the base. It needs a person.` }
  return { kind: 'resume', accepted: states.includes('stuck') }
}
