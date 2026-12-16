import type { StepRun } from '@shared/domain'
import { inferGate, type ApprovalGate } from '@/lib/runReducer'
import { ApprovalPanel } from './ApprovalPanel'
import { ConditionPanel } from './ConditionPanel'
import { QuestionsPanel } from './QuestionsPanel'
import { ToolRequestPanel } from './ToolRequestPanel'

/** The panel that answers whatever a step is waiting on. One place decides which, for the run console and the decisions list. */
export function GatePanel({ runId, step, gate, projectPath }: { runId: string; step: StepRun; gate: ApprovalGate | undefined; projectPath?: string }) {
  if (gate === 'condition') return <ConditionPanel key={`${step.path}:condition`} runId={runId} step={step} />
  if (gate === 'command') return <ToolRequestPanel key={`${step.path}:ask`} runId={runId} step={step} projectPath={projectPath} />
  if (step.questions?.length) return <QuestionsPanel key={`${step.path}:questions:${step.questionRounds ?? 0}`} runId={runId} step={step} />
  return <ApprovalPanel key={step.path} runId={runId} step={step} gate={gate ?? inferGate(step)} projectPath={projectPath} />
}

/** A short name for what a gate asks of the person, for lists. */
export function gateLabel(step: StepRun, gate: ApprovalGate | undefined): string {
  if (gate === 'condition') return 'Condition unclear'
  if (gate === 'command') return 'Asks to run a command'
  if (step.questions?.length) return 'Has questions'
  if (step.kind === 'pull-request') return 'Pull request plan'
  if (step.kind === 'for-each') return step.forEach ? `Start ${step.forEach.total} copies` : 'Start the copies'
  if (step.kind === 'command') return 'Run a command'
  if (step.kind === 'device') return 'Start a device'
  if (step.kind === 'quality') return 'Run a code quality scan'
  return (gate ?? inferGate(step)) === 'before' ? 'Approve the prompt' : 'Review the output'
}
