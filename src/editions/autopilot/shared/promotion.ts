import { trimChars } from '../../../shared/paths'
import type { PromotionSignal } from './types'

/** An id as sources write it: a Linear identifier (`LIN-123`) or a Notion short id (`TASK-45`). */
const TASK_ID = /\b([A-Z][A-Z0-9]{0,9}-\d{1,7}|NOTION-[0-9a-f]{32})\b/g
/** The edition's own branches carry the id in lower case (git branch names are slugs); only there is lower case read as an id, so `utf-8` and `sha-256` are not. */
const OWN_BRANCH_ID = /\bautopilot\/([a-z][a-z0-9]{0,9}-\d{1,7}|notion-[0-9a-f]{32})(?![0-9a-z])/g

/** Task ids named in a branch name, a pull request title or a commit message, in capitals (branch names are often lower-cased). Callers compare with known ids only. */
export function extractTaskIds(text: string): string[] {
  const found = new Set<string>()
  const head = text.slice(0, 4000)
  for (const match of [...head.matchAll(TASK_ID), ...head.matchAll(OWN_BRANCH_ID)]) if (match[1]) found.add(/^notion-/i.test(match[1]) ? `NOTION-${match[1].slice(7).toLowerCase()}` : match[1].toUpperCase())
  return [...found]
}

/** The branch name the edition gives work, so the id survives in git without any other record (`autopilot/LIN-123-fix-login`). */
export function branchNameFor(taskId: string, title: string): string {
  const slug = trimChars(trimChars(title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 40), '-', 'end')
  return `autopilot/${taskId}${slug ? `-${slug}` : ''}`
}

export interface PromotedCommit {
  sha: string
  message: string
  /** Branch or pull request title the commit came with, when known. */
  context?: string
}

/** Which of the tasks sitting in "merged to integration" appear in what reached production. Nothing else is touched. */
export function tasksReached(commits: readonly PromotedCommit[], waiting: readonly string[]): string[] {
  const wanted = new Set(waiting)
  const reached = new Set<string>()
  for (const commit of commits) for (const id of extractTaskIds(`${commit.message}\n${commit.context ?? ''}`)) if (wanted.has(id)) reached.add(id)
  return [...reached]
}

/** What the person is told about a signal, so the setup can say how reliable it is. */
export function describeSignal(signal: PromotionSignal): { label: string; reliability: 'none' | 'high' | 'good' | 'medium' } {
  switch (signal.kind) {
    case 'none':
      return { label: 'Not tracked: you move tasks to Done yourself', reliability: 'none' }
    case 'deployment':
      return { label: `A successful deployment to "${signal.environment}"`, reliability: 'high' }
    case 'release':
      return { label: 'A new release or tag', reliability: 'good' }
    case 'branch':
      return { label: `A merge into "${signal.branch}"`, reliability: 'medium' }
  }
}

/** The best signal the repository offers, in order of how faithful it is. The person confirms it in the setup. */
export function suggestSignal(found: { deploymentEnvironments: readonly string[]; hasReleases: boolean; prodBranches: readonly string[] }): PromotionSignal {
  const env = found.deploymentEnvironments.find((e) => /^prod(uction)?$/i.test(e))
  if (env) return { kind: 'deployment', environment: env }
  if (found.hasReleases) return { kind: 'release' }
  const branch = found.prodBranches[0]
  return branch ? { kind: 'branch', branch } : { kind: 'none' }
}
