import { assertNotProd, isProdBranch } from './branch-guard'
import type { EditionProjectConfig } from './types'
import { evidenceGaps, type Evidence } from './evidence'

/** What the TypeSafe question said about one piece of review text: does it still ask for something? */
export type TopicVerdict = 'clear' | 'pending' | 'unsure'

export interface ReviewThreadView {
  id: string
  resolved: boolean
}

export interface MergeInput {
  baseBranch: string
  draft: boolean
  checks: 'success' | 'pending' | 'failure' | 'none'
  /** A person (not the agent, not a bot) approved the latest commit. */
  humanApproved: boolean
  changesRequested: boolean
  mergeable: 'clean' | 'conflicting' | 'unknown'
  threads: ReviewThreadView[]
  /** Every comment and review text, with the verdict of the TypeSafe question. A comment with no verdict counts as unsure. */
  comments: { id: string; verdict?: TopicVerdict }[]
  /** The commit that would be merged, and the record of the checks on it. Asked for when the project requires evidence. */
  headSha?: string
  evidence?: Evidence
  /** Open pull requests of the same project that touch the same files and were opened first (ADR-0106). This one waits for them. */
  waitsFor?: { task: string; files: string[] }[]
}

/** What the gate reads of a project's configuration. The last two are optional so a caller without them asks for nothing more. */
export type MergeConfig = Pick<EditionProjectConfig, 'prodBranches' | 'integrationBranch'> & Partial<Pick<EditionProjectConfig, 'requireEvidence' | 'gateRules' | 'mergeWithoutApproval'>>

export interface MergeDecision {
  allowed: boolean
  /** Why not, in words for the person. Empty when allowed. */
  reasons: string[]
}

/**
 * The only place that decides a merge (ADR-0095). Every condition must hold, and any doubt is a "no": the pull request then
 * waits for a person. The merge target is checked against the production branches again here, whatever the caller did before.
 */
export function decideMerge(input: MergeInput, config: MergeConfig): MergeDecision {
  const reasons: string[] = []
  if (isProdBranch(input.baseBranch, config.prodBranches)) reasons.push(`The pull request targets "${input.baseBranch}", a production branch.`)
  else if (input.baseBranch !== config.integrationBranch) reasons.push(`It targets "${input.baseBranch}", not the integration branch "${config.integrationBranch}".`)
  if (input.draft) reasons.push('The pull request is still a draft.')
  if (input.checks !== 'success') reasons.push(input.checks === 'failure' ? 'Checks are failing.' : input.checks === 'pending' ? 'Checks are still running.' : 'There are no checks to wait for.')
  if (input.mergeable === 'conflicting') reasons.push('It has conflicts with the base branch.')
  else if (input.mergeable === 'unknown') reasons.push('GitHub has not yet worked out whether it merges cleanly.')
  if (input.changesRequested) reasons.push('A reviewer asked for changes.')
  // A solo project (ADR-0112) does not wait for an approval nobody else can give; every other condition still holds.
  const solo = config.mergeWithoutApproval === true
  if (!solo && !input.humanApproved) reasons.push('No person has approved the latest commit yet.')
  const open = input.threads.filter((t) => !t.resolved).length
  if (open > 0) reasons.push(`${open} review ${open === 1 ? 'thread is' : 'threads are'} still open.`)
  // No record of the checks on this very commit is not a pass (ADR-0105). New pushes bring new evidence; old evidence never carries over.
  // Without a person looking, the record of the checks on this very commit takes the place of the approval, so solo projects always ask for it.
  if (config.requireEvidence === true || solo) reasons.push(...evidenceGaps(input.evidence, input.headSha ?? '', config.gateRules ?? []))
  // Without a person, nobody has agreed to what the task did not ask for: a change that went beyond it waits for one (ADR-0145).
  const beyond = solo && !input.humanApproved ? (input.evidence?.warnings.length ?? 0) : 0
  if (beyond > 0) reasons.push(`The change goes beyond the task (${beyond} ${beyond === 1 ? 'thing' : 'things'} nobody asked for), so it waits for a person to approve or merge it.`)
  for (const w of input.waitsFor ?? []) reasons.push(`It waits for ${w.task}, which changes the same files (${w.files.join(', ')}).`)
  const doubtful = input.comments.filter((c) => c.verdict !== 'clear').length
  if (doubtful > 0) reasons.push(`${doubtful} ${doubtful === 1 ? 'comment may still ask' : 'comments may still ask'} for something.`)
  return { allowed: reasons.length === 0, reasons }
}

/** Throws unless the merge is allowed: the call that merges goes through this, never around it. */
export function assertMergeAllowed(input: MergeInput, config: MergeConfig): void {
  assertNotProd(input.baseBranch, config, 'merge')
  const decision = decideMerge(input, config)
  if (!decision.allowed) throw new Error(`Not merging: ${decision.reasons.join(' ')}`)
}
