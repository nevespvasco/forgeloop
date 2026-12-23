import type { StepRun } from '@shared/domain'
import { inferGate, type ApprovalGate } from '@/lib/runReducer'
import { ApprovalPanel } from './ApprovalPanel'
import { ConditionPanel } from './ConditionPanel'
import { QuestionsPanel } from './QuestionsPanel'
import { ToolRequestPanel } from './ToolRequestPanel'

/**
 * The panel that answers whatever a step is waiting on. One place decides which, for the run page and the Needs you list.
 * The key says which question it is: a step can ask twice in a row, and half an answer to the first must not carry over.
 */
export function GatePanel({ runId, step, gate, projectPath }: { runId: string; step: StepRun; gate: ApprovalGate | undefined; projectPath?: string }) {
  const asked = step.pendingCommand
  if (gate === 'condition') return <ConditionPanel key={`${step.path}:condition:${asked?.text ?? ''}`} runId={runId} step={step} />
  if (gate === 'command') return <ToolRequestPanel key={`${step.path}:ask:${asked?.tool ?? ''}:${asked?.text ?? ''}`} runId={runId} step={step} projectPath={projectPath} />
  if (step.questions?.length) return <QuestionsPanel key={`${step.path}:questions:${step.questionRounds ?? 0}`} runId={runId} step={step} />
  const kind = gate ?? inferGate(step)
  return <ApprovalPanel key={`${step.path}:${kind}:${step.retries ?? 0}`} runId={runId} step={step} gate={kind} projectPath={projectPath} />
}

/** A short name for what a gate asks of the person, for lists. */
export function gateLabel(step: StepRun, gate: ApprovalGate | undefined): string {
  if (gate === 'condition') return step.kind === 'loop' ? 'Decide if a loop is done' : 'Decide if a step should run'
  if (gate === 'command') return step.pendingCommand?.tool === 'ask' ? 'Answer the agent’s question' : step.pendingCommand && step.pendingCommand.tool !== 'Bash' ? `Allow the use of ${step.pendingCommand.tool}` : 'Allow a command'
  if (step.questions?.length) return 'Answer questions'
  if (step.kind === 'pull-request') return 'Approve a pull request'
  if (step.kind === 'for-each') return step.forEach ? `Start ${step.forEach.total} copies` : 'Start the copies'
  if (step.kind === 'command') return 'Run a command'
  if (step.kind === 'device') return 'Start a device'
  if (step.kind === 'quality') return 'Run a code quality scan'
  if (step.choices?.length) return 'Choose how the run goes on'
  return (gate ?? inferGate(step)) === 'before' ? 'Approve the instructions' : 'Review the output'
}
