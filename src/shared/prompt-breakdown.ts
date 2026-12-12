import { estimateTokens } from './domain-helpers'
import { renderTemplateParts } from './template'

/** What filled the prompt of a model step, in estimated tokens (the same estimate budgets use). */
export type PromptSource = 'instructions' | 'task' | 'files' | 'vault' | 'memory' | 'diff' | 'item' | 'previous' | 'earlier-steps' | 'feedback' | 'system' | 'skills'

export interface PromptPart {
  source: PromptSource
  tokens: number
}

const VARIABLE_SOURCE: Readonly<Record<string, PromptSource>> = {
  input: 'task',
  files: 'files',
  vault: 'vault',
  memory: 'memory',
  diff: 'diff',
  item: 'item',
  previous: 'previous',
  feedback: 'feedback',
  rejected: 'feedback'
}

const sourceOfVariable = (name: string): PromptSource | undefined => (name.startsWith('steps.') ? 'earlier-steps' : VARIABLE_SOURCE[name])

/**
 * Splits the prompt (and the system text) into what each part of it cost: the step's own words, and each of the
 * `{{files}}`, `{{memory}}`, `{{diff}}`… blocks. Parts that are empty are left out; the same source is summed.
 */
export function promptBreakdown(template: string, vars: Readonly<Record<string, string>>, system: string): PromptPart[] {
  const totals = new Map<PromptSource, number>()
  const add = (source: PromptSource, text: string): void => {
    const tokens = estimateTokens(text)
    if (tokens > 0) totals.set(source, (totals.get(source) ?? 0) + tokens)
  }
  for (const part of renderTemplateParts(template, vars)) {
    if (part.kind === 'text') add('instructions', part.text)
    else {
      const source = sourceOfVariable(part.name)
      if (source) add(source, part.text)
    }
  }
  for (const part of renderTemplateParts(system, vars)) add('system', part.text)
  return [...totals].map(([source, tokens]) => ({ source, tokens }))
}
