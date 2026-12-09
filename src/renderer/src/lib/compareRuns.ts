import type { Run, StepRun } from '@shared/domain'

export interface StepPair {
  /** `stepId` for plain steps; the path for loop iterations, so iteration 2 pairs with iteration 2. */
  key: string
  title: string
  left?: StepRun
  right?: StepRun
}

const keyOf = (s: StepRun): string => (s.iteration !== undefined || s.path.includes('/') ? s.path : s.stepId)

/** Lines the two runs' steps up by step: a step only one run has still shows, with the other side empty. Order follows the left run, then the right's extras. */
export function pairSteps(left: readonly StepRun[], right: readonly StepRun[]): StepPair[] {
  const rightByKey = new Map(right.map((s) => [keyOf(s), s]))
  const used = new Set<string>()
  const pairs: StepPair[] = []
  for (const l of left) {
    const key = keyOf(l)
    const r = rightByKey.get(key)
    if (r) used.add(key)
    pairs.push({ key, title: l.title, left: l, ...(r ? { right: r } : {}) })
  }
  for (const r of right) {
    const key = keyOf(r)
    if (!used.has(key) && !left.some((l) => keyOf(l) === key)) pairs.push({ key, title: r.title, right: r })
  }
  return pairs
}

export interface RunFigures {
  durationMs: number | undefined
  tokens: number
  costUsd: number | undefined
}

export function figuresOf(run: Pick<Run, 'startedAt' | 'finishedAt' | 'usage'>): RunFigures {
  return {
    durationMs: run.finishedAt !== undefined ? run.finishedAt - run.startedAt : undefined,
    tokens: run.usage.inputTokens + run.usage.outputTokens,
    costUsd: run.usage.costUsd
  }
}

/** `+12%` / `−5%` of `b` against `a`, or an empty string when either is missing or `a` is zero. */
export function relativeDelta(a: number | undefined, b: number | undefined): string {
  if (a === undefined || b === undefined || a === 0) return ''
  const percent = Math.round(((b - a) / a) * 100)
  return percent === 0 ? 'same' : `${percent > 0 ? '+' : '−'}${Math.abs(percent)}%`
}
