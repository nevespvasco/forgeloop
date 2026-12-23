import type { AgentPlanEntry, AgentToolCall } from '@shared/domain'
import type { WaterfallBar } from '../lib/waterfall'

/** A tool call of the kit's card: what the agent did, its status, and the arguments and result it can open. */
export interface KitToolCall {
  id: string
  name: string
  status: 'running' | 'success' | 'error'
  label: string
  args?: unknown
  result?: unknown
  error?: string
}

/** An agent's tool call (ACP) as the kit's tool call card takes it. A failed call carries what it was asked and what it printed. */
export function toKitToolCall(call: AgentToolCall): KitToolCall {
  const status = call.status === 'failed' ? 'error' : call.status === 'completed' ? 'success' : 'running'
  const changes = call.diffs?.map((d) => ({ path: d.path, added: lines(d.newText), removed: lines(d.oldText ?? '') }))
  const result: Record<string, unknown> = {}
  if (call.locations?.length) result.files = call.locations
  if (changes?.length) result.changes = changes
  if (call.output) result.output = call.output
  return {
    id: call.id,
    name: call.kind || 'tool',
    status,
    label: call.title || call.kind || 'Tool call',
    ...(call.input ? { args: { input: call.input } } : {}),
    ...(Object.keys(result).length > 0 ? { result } : {}),
    ...(status === 'error' ? { error: call.output || call.title || 'The call failed' } : {})
  }
}

const lines = (text: string): number => (text === '' ? 0 : text.split('\n').length)

export type TrailStatus = 'done' | 'running' | 'pending' | 'approval'

export interface KitTrailStep {
  id: string
  label: string
  status: TrailStatus
}

/** The plan an agent reported, as the kit's trail takes it: finished, the one being worked on, and what is left. */
export function planToTrail(entries: readonly AgentPlanEntry[]): KitTrailStep[] {
  return entries.map((e, i) => ({ id: String(i), label: e.content, status: e.status === 'completed' ? 'done' : e.status === 'in_progress' ? 'running' : 'pending' }))
}

export interface KitSpan {
  id: string
  name: string
  detail?: string
  kind: 'agent' | 'llm' | 'tool'
  start: number
  duration: number
  cost?: number
  tokens?: number
  error?: boolean
  children?: KitSpan[]
}

/**
 * The bars of a run (`buildWaterfall`) as the kit's trace tree: a step inside a loop iteration or a parallel group is a child
 * of the step whose path it continues. Seconds from the start of the run; a command or a device step is a tool call, a
 * container is an agent, everything else is a model call.
 */
export function barsToSpans(bars: readonly WaterfallBar[]): KitSpan[] {
  const byPath = new Map<string, KitSpan>()
  const roots: KitSpan[] = []
  const ordered = [...bars].sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.startMs - b.startMs)
  for (const bar of ordered) {
    const span: KitSpan = {
      id: bar.path,
      name: bar.title,
      kind: bar.kind === 'command' || bar.kind === 'device' || bar.kind === 'quality' ? 'tool' : bar.kind === 'loop' || bar.kind === 'parallel' || bar.kind === 'for-each' ? 'agent' : 'llm',
      start: bar.startMs / 1000,
      duration: Math.max(0.001, bar.durationMs / 1000),
      ...(bar.costUsd !== undefined ? { cost: bar.costUsd } : {}),
      ...(bar.tokens > 0 ? { tokens: bar.tokens } : {}),
      ...(bar.status === 'failed' ? { error: true } : {})
    }
    byPath.set(bar.path, span)
    // A step inside a loop is `loop#2/review`: it belongs to `loop`.
    const parent = byPath.get(bar.path.slice(0, Math.max(0, bar.path.lastIndexOf('/'))).replace(/#\d+$/, ''))
    if (parent && bar.path.includes('/')) (parent.children ??= []).push(span)
    else roots.push(span)
  }
  return roots
}
