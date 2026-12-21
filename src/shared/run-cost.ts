/**
 * What a run cost, step by step, in units that need no price list (Phase 0 of the efficiency plan). One unit is one plain input
 * token: a cache read counts 0.1, a cache write 1.25 and an output token 5, the usual ratios of the providers that bill this way.
 * It tells where a run's tokens went; `costOf` (domain-helpers) still turns usage into dollars with the user's own prices.
 */

export const READ_UNITS = 0.1
export const WRITE_UNITS = 1.25
export const OUTPUT_UNITS = 5

export interface UsageLike {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

/** The part of a stored step record this report reads. */
export interface StepUsageRecord {
  path: string
  /** When the step started. A step copied into a resumed run keeps the start of the attempt that ran it. */
  startedAt?: number
  status?: string
  usage?: UsageLike
}

export interface CostRow {
  label: string
  /** Calls that reached a model (their input was above zero). */
  calls: number
  /** Records of this step that never reached a model: a round skipped because its category had already passed, for one. */
  skipped: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  units: number
  /** This row's part of the run's units, 0 to 1. */
  share: number
}

export interface RunCostSummary {
  rows: CostRow[]
  totalUnits: number
  /** The cache writes' part of every unit in the run: the line the first measurements found largest. */
  cacheWriteShare: number
  /** Calls copied into this run from an earlier attempt (a resume): they cost something once, in the run that made them, and are left out here. */
  inheritedCalls: number
}

export interface SummaryOptions {
  /** When this attempt started: a record that started before it was inherited, not run by this attempt. */
  attemptStartedAt?: number
}

function split(usage: UsageLike): { plain: number; read: number; write: number } {
  const read = Math.min(usage.cacheReadTokens ?? 0, usage.inputTokens)
  const write = Math.min(usage.cacheWriteTokens ?? 0, usage.inputTokens - read)
  return { plain: usage.inputTokens - read - write, read, write }
}

/** `inputTokens` is the whole input, as everywhere else: the cached parts are part of it, never added to it. */
export function weightedUnits(usage: UsageLike): number {
  const { plain, read, write } = split(usage)
  return plain + read * READ_UNITS + write * WRITE_UNITS + usage.outputTokens * OUTPUT_UNITS
}

/** The step a record belongs to, without the round of the loop it ran in: `verify#3/fixes` and `verify#4/fixes` are both `fixes`. */
export function stepLabel(path: string): string {
  const last = (path.split('/').at(-1) ?? path).replace(/#\d+$/, '')
  return last || path
}

export function summarizeRunCost(steps: readonly StepUsageRecord[], options: SummaryOptions = {}): RunCostSummary {
  const byLabel = new Map<string, Omit<CostRow, 'share'>>()
  let writeUnits = 0
  let inheritedCalls = 0
  // A loop, a group or a for-each records what its children used: counting both would double it.
  const paths = steps.map((s) => s.path)
  const container = (path: string): boolean => paths.some((p) => p.startsWith(`${path}/`) || p.startsWith(`${path}#`))
  for (const step of steps.filter((s) => !container(s.path))) {
    const inherited = options.attemptStartedAt !== undefined && step.startedAt !== undefined && step.startedAt < options.attemptStartedAt
    if (inherited) {
      if (step.usage && step.usage.inputTokens > 0) inheritedCalls += 1
      continue
    }
    const label = stepLabel(step.path)
    const row = byLabel.get(label) ?? { label, calls: 0, skipped: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: 0 }
    byLabel.set(label, row)
    const usage = step.usage
    if (!usage || usage.inputTokens <= 0) {
      // Only a round that was skipped says so; a step that failed or was cancelled before a model answered is not one.
      if (step.status === 'skipped') row.skipped += 1
      continue
    }
    row.calls += 1
    row.inputTokens += usage.inputTokens
    row.outputTokens += usage.outputTokens
    row.cacheReadTokens += usage.cacheReadTokens ?? 0
    row.cacheWriteTokens += usage.cacheWriteTokens ?? 0
    row.units += weightedUnits(usage)
    writeUnits += split(usage).write * WRITE_UNITS
  }
  const totalUnits = [...byLabel.values()].reduce((n, r) => n + r.units, 0)
  const rows = [...byLabel.values()]
    .filter((r) => r.calls > 0 || r.skipped > 0)
    .sort((a, b) => b.units - a.units || a.label.localeCompare(b.label))
    .map((r) => ({ ...r, share: totalUnits > 0 ? r.units / totalUnits : 0 }))
  return { rows, totalUnits, cacheWriteShare: totalUnits > 0 ? writeUnits / totalUnits : 0, inheritedCalls }
}
