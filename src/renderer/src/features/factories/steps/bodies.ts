import type { Step } from '@shared/domain'
import type { StepIssues } from './stepIssues'

export interface BodyProps {
  step: Step
  rootSteps: Step[]
  projectPath?: string
  issues: StepIssues
  onChange(step: Step): void
}
