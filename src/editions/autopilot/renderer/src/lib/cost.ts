import type { Run, StepKind, StepRun } from '@shared/domain'
import type { UsageHistory, UsageSeries } from '@autopilot/shared/usage'
import type { ContextWindowCategory, CostStep, CostStepKind } from 'aifactory-ui'

/** Pure view logic of the two kit cards that show what a run cost and what filled the model's window (ADR-0091). */

const KIND: Partial<Record<StepKind, CostStepKind>> = {
  command: 'tool',
  device: 'tool',
  loop: 'agent',
  parallel: 'agent',
  'for-each': 'agent'
}
export const costKindOf = (kind: StepKind): CostStepKind => KIND[kind] ?? 'llm'

const sum = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0)
const top = (path: string): string => path.split(/[/#]/)[0] ?? path

function leaf(s: StepRun): CostStep {
  const duration = s.startedAt !== undefined && s.finishedAt !== undefined ? Math.max(0, s.finishedAt - s.startedAt) : undefined
  return {
    id: s.path,
    name: `${s.title}${s.iteration ? ` · round ${s.iteration}` : ''}`.slice(0, 60),
    kind: costKindOf(s.kind),
    ...(s.model ? { detail: s.model.slice(0, 40) } : {}),
    ...(s.usage ? { tokensIn: s.usage.inputTokens, tokensOut: s.usage.outputTokens, ...(s.usage.costUsd !== undefined ? { cost: s.usage.costUsd } : {}) } : {}),
    ...(duration !== undefined ? { duration } : {})
  }
}

/**
 * A run as the waterfall's steps: one per top-level step; a loop or a parallel group keeps its children inside it (the same split
 * as the lanes). A group's own run may not exist (the engine records only its children), so its name comes from the factory.
 * Steps that never ran cost nothing and are left out.
 */
export function costStepsOf(run: Pick<Run, 'stepRuns' | 'factory'> | undefined): CostStep[] {
  const ran = (run?.stepRuns ?? []).filter((s) => s.startedAt !== undefined && s.status !== 'skipped' && s.status !== 'pending')
  const groups = new Map<string, StepRun[]>()
  for (const s of ran) groups.set(top(s.path), [...(groups.get(top(s.path)) ?? []), s])
  const result: CostStep[] = []
  for (const [id, list] of groups) {
    // A group inside a loop has a record of its own that sums its children's usage: only the children are shown.
    const children = list.filter((s) => s.path !== id && !list.some((o) => o.path.startsWith(`${s.path}/`))).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
    const own = list.find((s) => s.path === id)
    if (children.length === 0 && own) {
      result.push(leaf(own))
      continue
    }
    const named = run?.factory.steps.find((f) => f.id === id)
    result.push({ id, name: (own?.title ?? named?.title ?? id).slice(0, 60), kind: 'agent', children: children.map(leaf) })
  }
  return result
}

/** What filled each part of a prompt, as the card names and colours it. The colours tell parts apart, so none is one that says how something went (ADR-0178). */
const SOURCE: Record<NonNullable<StepRun['promptParts']>[number]['source'], { label: string; color: string }> = {
  instructions: { label: 'Step instructions', color: 'var(--indigo)' },
  task: { label: 'Task', color: 'var(--orange)' },
  files: { label: 'Project files', color: 'var(--cyan)' },
  vault: { label: 'Obsidian notes', color: 'color-mix(in srgb, var(--violet) 55%, var(--bg))' },
  memory: { label: 'Memory', color: 'color-mix(in srgb, var(--pink) 55%, var(--bg))' },
  diff: { label: 'Diff', color: 'color-mix(in srgb, var(--orange) 55%, var(--bg))' },
  item: { label: 'Linked item', color: 'color-mix(in srgb, var(--indigo) 55%, var(--bg))' },
  previous: { label: 'Previous output', color: 'color-mix(in srgb, var(--cyan) 55%, var(--bg))' },
  'earlier-steps': { label: 'Earlier steps', color: 'var(--violet)' },
  feedback: { label: 'Reviewer feedback', color: 'var(--text-muted)' },
  system: { label: 'System text', color: 'var(--text-faint)' },
  skills: { label: 'Skills', color: 'var(--pink)' }
}

export interface ContextView {
  /** The step the numbers come from. */
  stepTitle: string
  model: string
  categories: ContextWindowCategory[]
  /** The window the agent reported; without it the card cannot say how full it is. */
  limit?: number
}

/** The last model step that recorded what its prompt was made of. */
export function contextOf(run: Pick<Run, 'stepRuns'> | undefined): ContextView | undefined {
  const step = [...(run?.stepRuns ?? [])]
    .filter((s) => s.model && s.promptParts && s.promptParts.some((p) => p.tokens > 0))
    .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
    .at(-1)
  if (!step?.promptParts) return undefined
  const tokens = new Map<keyof typeof SOURCE, number>()
  for (const p of step.promptParts) if (Number.isFinite(p.tokens) && p.tokens > 0) tokens.set(p.source, (tokens.get(p.source) ?? 0) + p.tokens)
  const categories = [...tokens]
    .sort((a, b) => b[1] - a[1])
    .map(([source, n]) => ({ id: source, label: SOURCE[source].label, color: SOURCE[source].color, tokens: Math.round(n) }))
  const size = step.context?.size
  return { stepTitle: step.title, model: step.model ?? '', categories, ...(size && size > 0 ? { limit: size } : {}) }
}
