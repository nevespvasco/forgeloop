import type { EffortLevel } from '@shared/domain'
import type { TaskSize } from './types'

/** What a step does, as far as the cost of the model for it goes. */
export type StepRole = 'explore' | 'read' | 'simple-review' | 'implement' | 'security-review' | 'architecture-review' | 'design-review' | 'coverage-review' | 'slice-plan' | 'verify-summary' | 'fix' | 'code-review' | 'plan' | 'build'

/** The existing model tiers: a provider's table maps them to its own models. */
export type ModelTier = 'fast' | 'balanced' | 'strong'

/**
 * Cheap models read and explore; the strong one implements and reviews what is risky (ADR-0100). Anything not listed is `balanced`,
 * so a new role costs the middle price until someone decides otherwise.
 */
export function tierForRole(role: StepRole): ModelTier {
  switch (role) {
    case 'explore':
    case 'read':
    case 'simple-review':
    case 'verify-summary':
      return 'fast'
    case 'implement':
    // The plan is the part of a task that is design: a miss there is built faithfully by the cheaper step that follows (ADR-0159).
    case 'plan':
    case 'security-review':
    case 'architecture-review':
      return 'strong'
    case 'design-review':
    // Whether the whole task is done is a hard judgement: a small model keeps failing it on what it cannot see (the middle tier at least).
    case 'coverage-review':
    // Cutting a large task into parts that stand alone is planning, not typing: the middle tier.
    case 'slice-plan':
    // Putting right what a round found is the step that runs most (most of a stuck task's time and tokens): the middle tier, not the strongest.
    case 'fix':
    // Building from a written plan is mostly typing: the middle tier, when the project asked to plan first (ADR-0159).
    case 'build':
    // The code review ran on the strongest tier in every round of every task (ADR-0139). It reads a diff the builder already checked with
    // the project's tests: the middle tier for ordinary tasks, the strongest only for the largest (`reviewRoleFor`).
    case 'code-review':
      return 'balanced'
  }
}

/**
 * How hard each role thinks on the Claude CLI (ADR-0135). Without it every call took the person's own Claude Code default (often `high`),
 * so reading, classifying and checklist reviews thought as hard as building. Output costs about five times input.
 *
 * * `low`: reading, classifying, checklist reviews and summaries: work with a clear answer.
 * * `medium`: building, cutting into slices, fixing and judging whether the task is covered: real work, but most of it is typing.
 * * `high`: security and architecture: few calls, and a miss is expensive.
 */
export function effortForRole(role: StepRole): EffortLevel {
  switch (role) {
    case 'explore':
    case 'read':
    case 'simple-review':
    case 'verify-summary':
      return 'low'
    case 'implement':
    case 'plan':
    case 'build':
    case 'slice-plan':
    case 'fix':
    case 'coverage-review':
    case 'design-review':
    case 'code-review':
      return 'medium'
    case 'security-review':
    case 'architecture-review':
      return 'high'
  }
}

/** The role of the code review step for a task size: the strongest tier only for an XL task, whose diff is the hardest to read. */
export const reviewRoleFor = (size: TaskSize): StepRole => (size === 'XL' ? 'implement' : 'code-review')

/** The tier and the effort of a role, together, so a step never gets one without the other. */
export const modelForRole = (role: StepRole): { tier: ModelTier; effort: EffortLevel } => ({ tier: tierForRole(role), effort: effortForRole(role) })

export interface SubagentInput {
  size: TaskSize
  /** The projection allows spending more on this task (it fits with room to spare). */
  budgetAllows: boolean
  /** The project's limit on parallel sub-agents. */
  maxParallel: number
}

/** How many sub-agents a task may use. Small and medium tasks never split; a large one only when the projection allows it. */
export function subagentCount(input: SubagentInput): number {
  const cap = Math.max(0, Math.min(input.maxParallel, HARD_LIMIT))
  if (!input.budgetAllows) return 0
  switch (input.size) {
    case 'S':
    case 'M':
      return 0
    case 'L':
      return Math.min(1, cap)
    case 'XL':
      return cap
  }
}

/** Whatever the setting says, a task never fans out wider than this. */
export const HARD_LIMIT = 4

/** The review steps worth running for a task, from what it touched. Security and architecture are the costly ones, so they are asked for, not default. */
export function reviewRoles(touched: { auth: boolean; dependencies: boolean; ui: boolean; structure: boolean; data: boolean }): StepRole[] {
  const roles: StepRole[] = ['simple-review']
  if (touched.auth || touched.dependencies || touched.data) roles.push('security-review')
  if (touched.structure) roles.push('architecture-review')
  if (touched.ui) roles.push('design-review')
  return roles
}
