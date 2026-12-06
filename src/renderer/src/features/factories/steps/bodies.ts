import type { Step } from '@shared/domain'
import type { StepIssues } from './stepIssues'

export interface BodyProps {
  step: Step
  rootSteps: Step[]
  projectPath?: string
  issues: StepIssues
  onChange(step: Step): void
  /** Renders the nested list of a loop or a parallel group. */
  renderNested(steps: Step[], onChange: (steps: Step[]) => void): import('react').ReactNode
}
