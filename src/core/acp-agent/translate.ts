/**
 * How a run looks to an ACP client (ADR-0057): a plan with one entry per top-level step, one tool call per step run, the model's
 * words as message chunks. Pure: events in, ACP updates out. Everything the client receives is capped; everything in a run is
 * already data, so nothing here executes or renders it.
 */
import type { ApprovalGateKind, Run, RunEvent, StepKind, StepRun } from '@shared/domain'
import { trimChars } from '@shared/paths'

export const MAX_TEXT_CHARS = 64 * 1024
export const MAX_TITLE_CHARS = 200

export type ToolKind = 'read' | 'edit' | 'execute' | 'fetch' | 'think' | 'other'

export type AgentUpdate =
  | { sessionUpdate: 'agent_message_chunk'; content: { type: 'text'; text: string } }
  | { sessionUpdate: 'plan'; entries: { content: string; priority: 'medium'; status: 'pending' | 'in_progress' | 'completed' }[] }
  | { sessionUpdate: 'tool_call'; toolCallId: string; title: string; kind: ToolKind; status: 'in_progress' }
  | { sessionUpdate: 'tool_call_update'; toolCallId: string; status: 'completed' | 'failed' }

const cap = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text)
const oneLine = (text: string, max: number): string => cap(text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(), max)

const KIND: Partial<Record<StepKind, ToolKind>> = { command: 'execute', device: 'execute', generate: 'think', review: 'think', test: 'execute', 'pull-request': 'other' }
export const toolKindOf = (kind: StepKind): ToolKind => KIND[kind] ?? 'other'

/** A top-level step has no `/` and no loop iteration in its path. */
const isTopLevel = (path: string): boolean => !path.includes('/') && !path.includes('#')

type PlanStatus = 'pending' | 'in_progress' | 'completed'

export interface TranslateState {
  /** Plan rows by top-level step id, in factory order. */
  plan: { id: string; title: string; status: PlanStatus }[]
  /** Include a finished step's whole output (replay of a stored run, which has no deltas). */
  replay: boolean
}

export function newTranslateState(replay = false): TranslateState {
  return { plan: [], replay }
}

const planUpdate = (state: TranslateState): AgentUpdate => ({
  sessionUpdate: 'plan',
  entries: state.plan.map((p) => ({ content: oneLine(p.title, MAX_TITLE_CHARS), priority: 'medium', status: p.status }))
})

export function planFromRun(run: Pick<Run, 'factory'>): TranslateState['plan'] {
  return run.factory.steps.slice(0, 100).map((s) => ({ id: s.id, title: s.title, status: 'pending' }))
}

function setStatus(state: TranslateState, step: StepRun, status: PlanStatus): boolean {
  if (!isTopLevel(step.path)) return false
  const row = state.plan.find((p) => p.id === step.stepId)
  if (!row || row.status === status) return false
  row.status = status
  return true
}

/** What to tell the client about one run event. Approvals and the end of the run are handled by the caller, which has to answer. */
export function translateEvent(event: RunEvent, state: TranslateState): AgentUpdate[] {
  switch (event.type) {
    case 'run.started':
      state.plan = planFromRun(event.run)
      return state.plan.length ? [planUpdate(state)] : []
    case 'step.started': {
      const out: AgentUpdate[] = [{ sessionUpdate: 'tool_call', toolCallId: event.step.path, title: oneLine(event.step.title, MAX_TITLE_CHARS) || event.step.stepId, kind: toolKindOf(event.step.kind), status: 'in_progress' }]
      if (setStatus(state, event.step, 'in_progress')) out.push(planUpdate(state))
      return out
    }
    case 'step.delta':
      return event.text ? [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: cap(event.text, MAX_TEXT_CHARS) } }] : []
    case 'step.finished': {
      const ok = event.step.status === 'succeeded' || event.step.status === 'skipped'
      const out: AgentUpdate[] = []
      if (state.replay && event.step.output)
        out.push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `${cap(event.step.output, MAX_TEXT_CHARS)}\n\n` } })
      out.push({ sessionUpdate: 'tool_call_update', toolCallId: event.step.path, status: ok ? 'completed' : 'failed' })
      if (setStatus(state, event.step, ok ? 'completed' : 'pending')) out.push(planUpdate(state))
      return out
    }
    default:
      return []
  }
}

/** The question a person sees when a run waits at a gate. Text a model or a command produced is shown as data, capped. */
export function gateTitle(step: StepRun, gate: ApprovalGateKind): string {
  const what =
    gate === 'command'
      ? `Run a command in “${step.title}”`
      : gate === 'condition'
        ? `Settle a condition for “${step.title}”`
        : gate === 'before'
          ? `Start “${step.title}”`
          : `Accept the result of “${step.title}”`
  return oneLine(what, MAX_TITLE_CHARS)
}

/** A command is never cut: the client's Approve must cover only what it was shown, and the engine already refused what is too long (ADR-0034). */
export function gateDetail(step: StepRun, gate: ApprovalGateKind): string {
  if (gate === 'command') return step.pendingCommand?.text ?? ''
  const raw = gate === 'condition' ? (step.pendingCommand?.text ?? '') : gate === 'after' ? step.output : (step.prompt ?? '')
  return cap(raw ?? '', 4000)
}

/** A name a person can type after a slash: lower case, letters, digits and hyphens, unique among `taken`. */
export function commandName(name: string, taken: Set<string>): string {
  const base = trimChars(name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 40) || 'factory'
  let candidate = base
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${base}-${n}`
  taken.add(candidate)
  return candidate
}
