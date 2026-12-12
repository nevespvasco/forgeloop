import type { StepRun } from '@shared/domain'

export type ContextPart = NonNullable<StepRun['promptParts']>[number]

export const SOURCE_LABEL: Record<ContextPart['source'], string> = {
  instructions: 'Step instructions',
  task: 'Task',
  files: 'Project files',
  vault: 'Obsidian notes',
  memory: 'Memory',
  diff: 'Diff',
  item: 'Linked item',
  previous: 'Previous output',
  'earlier-steps': 'Earlier steps',
  feedback: 'Reviewer feedback',
  system: 'System text',
  skills: 'Skills'
}

export interface ContextSegment {
  source: ContextPart['source']
  label: string
  tokens: number
  /** Share of the prompt, 0..100. */
  percent: number
}

/** The parts largest first, each with its share of the total; the total and the share served from the provider's cache. */
export function contextMap(parts: readonly ContextPart[] | undefined, usage: StepRun['usage']): { segments: ContextSegment[]; total: number; cachedPercent: number | undefined } {
  const clean = (parts ?? []).filter((p) => p.tokens > 0)
  const total = clean.reduce((sum, p) => sum + p.tokens, 0)
  const segments = clean
    .map((p) => ({ source: p.source, label: SOURCE_LABEL[p.source], tokens: p.tokens, percent: total === 0 ? 0 : (p.tokens / total) * 100 }))
    .sort((a, b) => b.tokens - a.tokens)
  const cachedPercent = usage?.cacheReadTokens !== undefined && usage.inputTokens > 0 ? Math.min(100, (usage.cacheReadTokens / usage.inputTokens) * 100) : undefined
  return { segments, total, cachedPercent }
}
