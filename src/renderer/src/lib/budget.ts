import type { Budget, Usage } from '@shared/domain'

export type ParsedOptional = { ok: true; value: number | undefined } | { ok: false; error: string }

/** Parses an optional positive number from a text input. Empty means "not set". */
export function parseOptionalPositive(text: string, options: { integer?: boolean; label: string }): ParsedOptional {
  const trimmed = text.trim()
  if (trimmed === '') return { ok: true, value: undefined }
  if (!/^[+-]?(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(trimmed)) return { ok: false, error: `${options.label} must be a number.` }
  const value = Number(trimmed)
  if (!Number.isFinite(value) || value <= 0) return { ok: false, error: `${options.label} must be greater than 0, or left empty for no limit.` }
  if (options.integer && !Number.isInteger(value)) return { ok: false, error: `${options.label} must be a whole number.` }
  return { ok: true, value }
}

/** A budget with neither limit is stored as `undefined`. */
export function cleanBudget(maxCostUsd: number | undefined, maxTokens: number | undefined): Budget | undefined {
  if (maxCostUsd === undefined && maxTokens === undefined) return undefined
  return { ...(maxCostUsd !== undefined ? { maxCostUsd } : {}), ...(maxTokens !== undefined ? { maxTokens } : {}) }
}

export interface BudgetProgress {
  tokens: number
  maxTokens?: number
  /** 0..1+ (not clamped), undefined without a token limit. */
  tokenRatio?: number
  costUsd?: number
  maxCostUsd?: number
  costRatio?: number
  /** A cost limit is set but no step has pricing, so the cost cannot be tracked. */
  costUntracked: boolean
  level: 'ok' | 'warn' | 'over'
}

/** How far a run is toward a factory budget; undefined when the budget sets no limit. */
export function budgetProgress(budget: Budget | undefined, usage: Pick<Usage, 'inputTokens' | 'outputTokens' | 'costUsd'>): BudgetProgress | undefined {
  if (!budget || (budget.maxCostUsd === undefined && budget.maxTokens === undefined)) return undefined
  const tokens = usage.inputTokens + usage.outputTokens
  const tokenRatio = budget.maxTokens ? tokens / budget.maxTokens : undefined
  // Nothing has been spent yet: the meter starts at zero instead of claiming the cost cannot be tracked.
  const costUsd = usage.costUsd ?? (tokens === 0 && budget.maxCostUsd !== undefined ? 0 : undefined)
  const costRatio = budget.maxCostUsd !== undefined && costUsd !== undefined ? costUsd / budget.maxCostUsd : undefined
  const worst = Math.max(tokenRatio ?? 0, costRatio ?? 0)
  return {
    tokens,
    maxTokens: budget.maxTokens,
    tokenRatio,
    costUsd,
    maxCostUsd: budget.maxCostUsd,
    costRatio,
    costUntracked: budget.maxCostUsd !== undefined && costUsd === undefined,
    level: worst > 1 ? 'over' : worst >= 0.8 ? 'warn' : 'ok'
  }
}

