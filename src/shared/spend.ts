/**
 * Daily spend: what today's runs used, overall and per provider, against the daily limits, and what one more run of a
 * factory is likely to add, estimated from its own recent runs.
 *
 * Pure and browser-safe. Core enforces with it, the UI and the mock API show it, so numbers and wording agree
 * everywhere. Decision record: docs/adr/0028-daily-limits-per-provider-and-forecast.md.
 *
 * Two measures, two scopes: a limit can be set in USD (needs provider pricing, ADR-0011) and in tokens (works for
 * unpriced providers too, such as CLIs on a subscription), for all providers together (Settings → Providers) and for each
 * provider (Settings → Providers). A run is refused at start only when a limit it would draw on is already reached;
 * a limit one more run is likely to pass is a warning the user can run through.
 */
import { formatUsd, type ModelLevel } from './domain-helpers'
import type { Budget, Factory, ModelChoice, ProviderConfig, ProviderTierModels, Run, RunDailyLimits, Settings, Step, StepRun } from './domain'
import { isModelStepKind, loopEscalates, resolveStepModel, type ProviderLike } from './model-strategy'

export interface DailyLimit {
  maxCostUsd?: number
  maxTokens?: number
}

export interface SpendTally {
  /** Estimated USD of the priced model calls. */
  costUsd: number
  /** Input + output tokens of every model call, priced or not. */
  tokens: number
  /** Tokens of calls without a price: counted in `tokens`, missing from `costUsd`. */
  unpricedTokens: number
  /** Runs that used this scope at least once. */
  runs: number
}

export interface SpendLine extends SpendTally {
  scope: 'all' | 'provider'
  /** Absent for `all`. */
  providerId?: string
  /** "All providers", or the provider's name. */
  name: string
  limit: DailyLimit
}

export interface SpendReport {
  /** Epoch ms of local midnight: the window is from then until now. */
  since: number
  all: SpendLine
  /** Providers that used something today or have a daily limit; the ones that used most first. */
  providers: SpendLine[]
}

export interface EstimateLine {
  providerId?: string
  name: string
  /** Mean estimated USD per run; absent when none of the sampled runs had a price here. */
  costUsd?: number
  /** The most expensive sampled run. */
  highCostUsd?: number
  /** Mean tokens per run. */
  tokens: number
  highTokens: number
}

export interface RunEstimate {
  /** How many recent runs the estimate is based on (0: no history, nothing to estimate). */
  sampleSize: number
  /** `succeeded` runs when there are any, else every finished run that used a model. */
  basis: 'succeeded' | 'finished' | 'none'
  all: EstimateLine
  providers: EstimateLine[]
}

/** `reached`: already at the limit (the run is refused). `will-exceed`: a typical run passes it. `may-exceed`: the costliest recent run would. */
export type LimitLevel = 'reached' | 'will-exceed' | 'may-exceed'

export interface LimitWarning {
  scope: 'all' | 'provider'
  providerId?: string
  name: string
  measure: 'cost' | 'tokens'
  level: LimitLevel
  spent: number
  limit: number
  /** Typical next run (mean of recent runs), when there is history. */
  estimate?: number
  /** Costliest recent run. */
  high?: number
  /** Safe to show as-is. */
  message: string
}

export interface LimitCheck {
  /** Limits already reached that this run would draw on: starting is refused. */
  blocking: LimitWarning[]
  /** Limits one more run is likely (or could) pass. Starting is allowed. */
  warnings: LimitWarning[]
}

export interface SpendForecast {
  report: SpendReport
  estimate: RunEstimate
  /** Providers the next run is expected to call (from the model strategy, `auto` resolved to the first ready provider). */
  providerIds: string[]
  check: LimitCheck
}

/** How many recent runs of a factory the estimate looks at. */
export const ESTIMATE_SAMPLE = 10

export const ALL_PROVIDERS = 'All providers'

export function startOfLocalDay(now: number = Date.now()): number {
  const midnight = new Date(now)
  midnight.setHours(0, 0, 0, 0)
  return midnight.getTime()
}

export function settingsLimit(settings: Pick<Settings, 'dailyBudgetUsd' | 'dailyMaxTokens'>): DailyLimit {
  return limitOf(settings.dailyBudgetUsd, settings.dailyMaxTokens)
}

export function providerLimit(provider: Pick<ProviderConfig, 'dailyBudgetUsd' | 'dailyMaxTokens'>): DailyLimit {
  return limitOf(provider.dailyBudgetUsd, provider.dailyMaxTokens)
}

function limitOf(maxCostUsd: number | undefined, maxTokens: number | undefined): DailyLimit {
  return { ...(maxCostUsd !== undefined ? { maxCostUsd } : {}), ...(maxTokens !== undefined ? { maxTokens } : {}) }
}

export const hasLimit = (limit: DailyLimit): boolean => limit.maxCostUsd !== undefined || limit.maxTokens !== undefined

/** What the maths reads from a run, so the core can keep a slim copy of a finished run instead of its step output. */
export type SpendRun = Pick<Run, 'startedAt'> & { stepRuns: readonly Pick<StepRun, 'providerId' | 'usage' | 'startedAt'>[] }
type RunLike = SpendRun

const emptyTally = (): SpendTally => ({ costUsd: 0, tokens: 0, unpricedTokens: 0, runs: 0 })

/**
 * Model usage of one run, overall and per provider. Steps a resumed run copied from the run it resumes (they started
 * before this run did) are left out: that money was spent by the earlier run and is already counted there.
 */
export function tallyRun(run: RunLike): { all: SpendTally; byProvider: Map<string, SpendTally>; priced: Set<string> } {
  const all = emptyTally()
  const byProvider = new Map<string, SpendTally>()
  const priced = new Set<string>()
  for (const step of run.stepRuns) {
    if (!step.usage || !step.providerId) continue
    if (step.startedAt !== undefined && step.startedAt < run.startedAt) continue
    const tokens = step.usage.inputTokens + step.usage.outputTokens
    const cost = step.usage.costUsd
    const line = byProvider.get(step.providerId) ?? emptyTally()
    for (const t of [all, line]) {
      t.tokens += tokens
      if (cost === undefined) t.unpricedTokens += tokens
      else t.costUsd += cost
    }
    if (cost !== undefined) priced.add(step.providerId)
    byProvider.set(step.providerId, line)
  }
  if (all.tokens > 0) all.runs = 1
  for (const line of byProvider.values()) line.runs = 1
  return { all, byProvider, priced }
}

function add(into: SpendTally, from: SpendTally): void {
  into.costUsd += from.costUsd
  into.tokens += from.tokens
  into.unpricedTokens += from.unpricedTokens
  into.runs += from.runs
}

type ProviderInfo = Pick<ProviderConfig, 'id' | 'name' | 'dailyBudgetUsd' | 'dailyMaxTokens'>

/** Today's usage (local midnight until `now`) against the daily limits. `runs` may hold older runs: they are skipped. */
export function spendReport(input: {
  runs: readonly RunLike[]
  /** Model calls made around runs, such as scoring (ADR-0147): their usage counts, but they are not runs. */
  extra?: readonly RunLike[]
  providers: readonly ProviderInfo[]
  settings: Pick<Settings, 'dailyBudgetUsd' | 'dailyMaxTokens'>
  now?: number
}): SpendReport {
  const since = startOfLocalDay(input.now)
  const all = emptyTally()
  const byProvider = new Map<string, SpendTally>()
  const counted = [...input.runs.map((run) => ({ run, isRun: true })), ...(input.extra ?? []).map((run) => ({ run, isRun: false }))]
  for (const { run, isRun } of counted) {
    if (run.startedAt < since) continue
    const tally = tallyRun(run)
    if (!isRun) {
      tally.all.runs = 0
      for (const line of tally.byProvider.values()) line.runs = 0
    }
    add(all, tally.all)
    for (const [id, line] of tally.byProvider) {
      const into = byProvider.get(id) ?? emptyTally()
      add(into, line)
      byProvider.set(id, into)
    }
  }
  const providers: SpendLine[] = []
  for (const provider of input.providers) {
    const tally = byProvider.get(provider.id) ?? emptyTally()
    const limit = providerLimit(provider)
    if (tally.tokens === 0 && !hasLimit(limit)) continue
    providers.push({ ...tally, scope: 'provider', providerId: provider.id, name: provider.name, limit })
  }
  // A provider deleted since it was used today still counts toward the total; list it under its id.
  for (const [id, tally] of byProvider)
    if (!input.providers.some((p) => p.id === id)) providers.push({ ...tally, scope: 'provider', providerId: id, name: id, limit: {} })
  providers.sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens || a.name.localeCompare(b.name))
  return { since, all: { ...all, scope: 'all', name: ALL_PROVIDERS, limit: settingsLimit(input.settings) }, providers }
}

/**
 * What one more run is likely to use, from the factory's most recent runs (newest first in `history`): the mean per
 * run, and the costliest run as the upper end. Succeeded runs are the sample when there are any, since a failed run
 * stopped early and would make the next one look cheaper than it is.
 */
export function estimateNextRun(
  history: readonly (RunLike & Pick<Run, 'status'>)[],
  providers: readonly Pick<ProviderConfig, 'id' | 'name'>[],
  sample: number = ESTIMATE_SAMPLE
): RunEstimate {
  const finished = history.filter((r) => r.status === 'succeeded' || r.status === 'failed' || r.status === 'cancelled')
  const succeeded = finished.filter((r) => r.status === 'succeeded')
  const basis: RunEstimate['basis'] = succeeded.length > 0 ? 'succeeded' : 'finished'
  const picked = (succeeded.length > 0 ? succeeded : finished).map(tallyRun).filter((t) => t.all.tokens > 0).slice(0, sample)
  const nameOf = (id: string): string => providers.find((p) => p.id === id)?.name ?? id
  if (picked.length === 0) return { sampleSize: 0, basis: 'none', all: { name: ALL_PROVIDERS, tokens: 0, highTokens: 0 }, providers: [] }

  const line = (name: string, pick: (t: ReturnType<typeof tallyRun>) => SpendTally | undefined, isPriced: (t: ReturnType<typeof tallyRun>) => boolean, providerId?: string): EstimateLine => {
    const tallies = picked.map((t) => pick(t) ?? emptyTally())
    const priced = picked.some(isPriced)
    const tokens = tallies.map((t) => t.tokens)
    const costs = tallies.map((t) => t.costUsd)
    return {
      ...(providerId ? { providerId } : {}),
      name,
      ...(priced ? { costUsd: mean(costs), highCostUsd: Math.max(...costs) } : {}),
      tokens: Math.round(mean(tokens)),
      highTokens: Math.max(...tokens)
    }
  }

  const ids = [...new Set(picked.flatMap((t) => [...t.byProvider.keys()]))]
  return {
    sampleSize: picked.length,
    basis,
    all: line(ALL_PROVIDERS, (t) => t.all, (t) => t.priced.size > 0),
    providers: ids
      .map((id) => line(nameOf(id), (t) => t.byProvider.get(id), (t) => t.priced.has(id), id))
      .sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0) || b.tokens - a.tokens)
  }
}

const mean = (values: number[]): number => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0)

const usd = (value: number): string => `USD ${value.toFixed(2)}`
const tokenText = (value: number): string => `${Math.round(value).toLocaleString('en-US')} tokens`

/**
 * Which daily limits stand in the way of one more run. `providerIds` are the providers the run will call; a provider
 * limit counts only for those. Without an `estimate` only `reached` limits are reported (that is the start guard).
 */
export function checkDailyLimits(report: SpendReport, options: { providerIds: readonly string[]; estimate?: RunEstimate }): LimitCheck {
  const blocking: LimitWarning[] = []
  const warnings: LimitWarning[] = []
  const scopes: { line: SpendLine; estimate?: EstimateLine }[] = [{ line: report.all, estimate: options.estimate?.all }]
  for (const id of new Set(options.providerIds)) {
    const line = report.providers.find((p) => p.providerId === id)
    if (!line || !hasLimit(line.limit)) continue
    scopes.push({ line, estimate: options.estimate?.providers.find((p) => p.providerId === id) ?? (options.estimate?.sampleSize ? { name: line.name, tokens: 0, highTokens: 0 } : undefined) })
  }

  for (const { line, estimate } of scopes) {
    const measures: { measure: 'cost' | 'tokens'; spent: number; limit?: number; estimate?: number; high?: number }[] = [
      { measure: 'cost', spent: line.costUsd, limit: line.limit.maxCostUsd, estimate: estimate?.costUsd, high: estimate?.highCostUsd },
      { measure: 'tokens', spent: line.tokens, limit: line.limit.maxTokens, estimate: estimate?.tokens, high: estimate?.highTokens }
    ]
    for (const m of measures) {
      if (m.limit === undefined) continue
      const level: LimitLevel | undefined =
        m.spent >= m.limit
          ? 'reached'
          : m.estimate !== undefined && m.spent + m.estimate > m.limit
            ? 'will-exceed'
            : m.high !== undefined && m.spent + m.high > m.limit
              ? 'may-exceed'
              : undefined
      if (!level) continue
      const warning: LimitWarning = {
        scope: line.scope,
        ...(line.providerId ? { providerId: line.providerId } : {}),
        name: line.name,
        measure: m.measure,
        level,
        spent: m.spent,
        limit: m.limit,
        ...(m.estimate !== undefined ? { estimate: m.estimate } : {}),
        ...(m.high !== undefined ? { high: m.high } : {}),
        message: ''
      }
      warning.message = describeLimit(warning, options.estimate?.sampleSize ?? 0)
      ;(level === 'reached' ? blocking : warnings).push(warning)
    }
  }
  return { blocking, warnings }
}

/** One sentence per limit, the same in core errors, the Run tab and the mock API. */
export function describeLimit(w: Pick<LimitWarning, 'scope' | 'name' | 'measure' | 'level' | 'spent' | 'limit' | 'estimate' | 'high'>, sampleSize = 0): string {
  const fmt = w.measure === 'cost' ? usd : tokenText
  const where = w.scope === 'all' ? 'Settings → Providers' : `Settings → Providers → ${w.name}`
  const what = w.scope === 'all' ? `Today's ${w.measure === 'cost' ? 'budget' : 'token limit'}` : `${w.name}'s daily ${w.measure === 'cost' ? 'budget' : 'token limit'}`
  if (w.level === 'reached')
    return `${what} of ${fmt(w.limit)} is used up (${fmt(w.spent)} used). Raise it in ${where}, or try again tomorrow.`
  const runs = sampleSize === 1 ? 'the last run' : `the last ${sampleSize} runs`
  if (w.level === 'will-exceed')
    return `${what} of ${fmt(w.limit)} will likely be passed: ${fmt(w.spent)} used so far, and a run of this factory uses about ${fmt(w.estimate ?? 0)} (average of ${runs}).`
  return `${what} of ${fmt(w.limit)} could be passed: ${fmt(w.spent)} used so far, and the costliest of ${runs} used ${fmt(w.high ?? 0)}.`
}

/** Short form for compact places (a meter caption). */
export function formatLimitValue(measure: 'cost' | 'tokens', value: number): string {
  return measure === 'cost' ? formatUsd(value) : tokenText(value)
}

/**
 * The providers a run of this factory will call, from the same resolver the engine uses. `auto` is true when at least
 * one model step has no provider at any layer: the first ready provider is picked at run time, which only the caller
 * (core, with access to keys and executables) can tell.
 */
export function plannedProviders(input: {
  factory: Pick<Factory, 'steps' | 'providerId' | 'model' | 'modelStrategy'> & Partial<Pick<Factory, 'tierModels'>>
  override?: ModelChoice
  providerTierModels?: ProviderTierModels
  /** The levels that exist; a step on a level that does not resolves as Auto, as in a run. */
  levels?: readonly ModelLevel[]
  defaultProviderId?: string
  providers: readonly ProviderLike[]
}): { providerIds: string[]; auto: boolean } {
  const ids = new Set<string>()
  let auto = false
  const resolve = (step: Step, escalate: boolean): void => {
    const resolution = resolveStepModel({
      step, ...(escalate ? { escalate } : {}), override: input.override, factory: input.factory,
      providerTierModels: input.providerTierModels, ...(input.levels ? { levels: input.levels } : {}), defaultProviderId: input.defaultProviderId, providers: input.providers
    })
    if (resolution.providerId) ids.add(resolution.providerId)
    else auto = true
  }
  const visit = (steps: readonly Step[], escalates = false): void => {
    for (const step of steps) {
      if (step.disabled) continue
      // A loop that can escalate calls its body both ways: the first passes as written, the later ones as `strong` (ADR-0037).
      if (step.steps?.length) visit(step.steps, escalates || (step.kind === 'loop' && loopEscalates(step)))
      if (!isModelStepKind(step.kind)) continue
      resolve(step, false)
      if (escalates) resolve(step, true)
    }
  }
  visit(input.factory.steps)
  return { providerIds: [...ids], auto }
}

/* ------------------------- limits inside wider limits (ADR-0058) ------------------------- */

/**
 * A narrower limit can never be looser than the wider one it sits in: a provider's daily limit and a factory's run budget
 * are capped by the daily limit for all providers. The UI refuses a higher value, and a run is stopped at the lower one.
 */
export interface LimitCeiling {
  value: number
  /** Names the wider limit, safe to show: "the daily budget for all providers". */
  from: string
}

export interface LimitCeilings {
  cost?: LimitCeiling
  tokens?: LimitCeiling
}

const ALL_FROM = { cost: 'the daily budget for all providers', tokens: 'the daily token limit for all providers' } as const
const LIMITS_WHERE = 'Settings → Providers'

/** What caps a provider's daily limits and a factory's run budget: the daily limits for all providers. */
export function globalCeilings(settings: Pick<Settings, 'dailyBudgetUsd' | 'dailyMaxTokens'> | null | undefined): LimitCeilings {
  return {
    ...(settings?.dailyBudgetUsd !== undefined ? { cost: { value: settings.dailyBudgetUsd, from: ALL_FROM.cost } } : {}),
    ...(settings?.dailyMaxTokens !== undefined ? { tokens: { value: settings.dailyMaxTokens, from: ALL_FROM.tokens } } : {})
  }
}

const formatMeasure = (measure: 'cost' | 'tokens', value: number): string => (measure === 'cost' ? usd(value) : tokenText(value))

/** Why a value cannot be saved under its ceiling, or undefined when it can. */
export function ceilingProblem(measure: 'cost' | 'tokens', value: number | undefined, ceilings: LimitCeilings): string | undefined {
  const ceiling = ceilings[measure]
  if (value === undefined || !ceiling || value <= ceiling.value) return undefined
  return `At most ${formatMeasure(measure, ceiling.value)}: ${ceiling.from} (${LIMITS_WHERE}) is lower.`
}

/** For a value saved before the wider limit was lowered: what actually applies. Undefined when the value is within it. */
export function cappedNote(measure: 'cost' | 'tokens', value: number | undefined, ceilings: LimitCeilings): string | undefined {
  const ceiling = ceilings[measure]
  if (value === undefined || !ceiling || value <= ceiling.value) return undefined
  return `Capped at ${formatMeasure(measure, ceiling.value)} by ${ceiling.from}.`
}

/** The daily limits a new run freezes: all providers, and every provider that has its own. Undefined when none is set. */
export function runDailyLimits(
  settings: Pick<Settings, 'dailyBudgetUsd' | 'dailyMaxTokens'>,
  providers: readonly Pick<ProviderConfig, 'id' | 'name' | 'dailyBudgetUsd' | 'dailyMaxTokens'>[]
): RunDailyLimits | undefined {
  const all = settingsLimit(settings)
  const limited = providers.filter((p) => hasLimit(providerLimit(p)))
  if (!hasLimit(all) && limited.length === 0) return undefined
  return {
    ...(hasLimit(all) ? { all } : {}),
    ...(limited.length ? { providers: Object.fromEntries(limited.map((p) => [p.id, { name: p.name, ...providerLimit(p) }])) } : {})
  }
}

/** The run budget that applies: each measure the lower of the factory's budget and the daily limit for all providers. */
export function effectiveRunBudget(budget: Budget | undefined, limits: RunDailyLimits | undefined): Budget | undefined {
  const lower = (a: number | undefined, b: number | undefined): number | undefined => (a === undefined ? b : b === undefined ? a : Math.min(a, b))
  const maxCostUsd = lower(budget?.maxCostUsd, limits?.all?.maxCostUsd)
  const maxTokens = lower(budget?.maxTokens, limits?.all?.maxTokens)
  if (maxCostUsd === undefined && maxTokens === undefined) return undefined
  return { ...(maxCostUsd !== undefined ? { maxCostUsd } : {}), ...(maxTokens !== undefined ? { maxTokens } : {}) }
}

/**
 * Whether this run's own spending (resumed steps are the earlier run's) passed a daily limit it froze at start: one run
 * never spends more than a whole day may. Returns the reason, starting with "Budget exceeded" like the factory budget.
 */
export function runLimitExceeded(run: Pick<Run, 'startedAt' | 'stepRuns' | 'dailyLimits'>): string | undefined {
  const limits = run.dailyLimits
  if (!limits) return undefined
  const tally = tallyRun(run)
  const over = (spent: SpendTally, limit: DailyLimit | undefined, name: (measure: 'cost' | 'tokens') => string): string | undefined => {
    if (limit?.maxCostUsd !== undefined && spent.costUsd > limit.maxCostUsd)
      return `Budget exceeded: ${usd(spent.costUsd)} is over ${name('cost')} of ${usd(limit.maxCostUsd)}`
    if (limit?.maxTokens !== undefined && spent.tokens > limit.maxTokens)
      return `Budget exceeded: ${tokenText(spent.tokens)} is over ${name('tokens')} of ${tokenText(limit.maxTokens)}`
    return undefined
  }
  const all = over(tally.all, limits.all, (m) => ALL_FROM[m])
  if (all) return all
  for (const [id, limit] of Object.entries(limits.providers ?? {})) {
    const spent = tally.byProvider.get(id)
    if (!spent) continue
    const reason = over(spent, limit, (m) => `${limit.name}'s daily ${m === 'cost' ? 'budget' : 'token limit'}`)
    if (reason) return reason
  }
  return undefined
}

/* ------------------------- provider allowance windows ------------------------ */

/**
 * Allowance: how much of what a provider lets the user use is spent, and when each window resets. A window is one
 * limit with its own clock: a subscription's rolling 5-hour and weekly limits (read from the provider), a daily limit the
 * user set (counted here). Decision record: docs/adr/0069-reading-provider-allowance-windows.md.
 */
export type QuotaKind = 'five-hour' | 'weekly' | 'weekly-model' | 'per-minute' | 'daily'
export type QuotaStatus = 'ok' | 'warning' | 'blocked'

export interface QuotaWindow {
  kind: QuotaKind
  /** Narrows the kind, e.g. the model a `weekly-model` window belongs to. */
  label?: string
  /** 0..1 (may pass 1 when over). Absent when the provider only said allowed or not. */
  usedFraction?: number
  used?: { costUsd?: number; tokens?: number }
  limit?: { costUsd?: number; tokens?: number }
  /** ISO time the window resets. Absent when unknown. */
  resetsAt?: string
  status: QuotaStatus
  /** `provider`: the provider said so. `local`: counted from this app's own runs. */
  source: 'provider' | 'local'
  /** The window's reset time had passed when it was read, so what it showed is out of date and counts as unused. */
  stale?: boolean
}

export interface ProviderAllowance {
  providerId: string
  name: string
  billing?: 'metered' | 'subscription'
  windows: QuotaWindow[]
  /** The window closest to its limit (a blocked one first). */
  tightest?: QuotaWindow
  /** Epoch ms the provider last reported anything; absent when only local windows exist. */
  observedAt?: number
}

const STATUS_RANK: Record<QuotaStatus, number> = { ok: 0, warning: 1, blocked: 2 }

/** The window closest to its limit: blocked first, then the highest used fraction. */
export function tightestWindow(windows: readonly QuotaWindow[]): QuotaWindow | undefined {
  let best: QuotaWindow | undefined
  for (const w of windows) {
    if (!best) best = w
    else if (STATUS_RANK[w.status] > STATUS_RANK[best.status]) best = w
    else if (STATUS_RANK[w.status] === STATUS_RANK[best.status] && (w.usedFraction ?? -1) > (best.usedFraction ?? -1)) best = w
  }
  return best
}

/** Milliseconds from `now` until `resetsAt` (never negative); undefined when there is no usable reset time. */
export function timeUntil(resetsAt: string | undefined, now: number): number | undefined {
  if (!resetsAt) return undefined
  const at = Date.parse(resetsAt)
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined
}

/** "45s", "12m", "1h 48m", "2d 3h": the two largest units, enough to plan around. */
export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

export function quotaTitle(window: Pick<QuotaWindow, 'kind' | 'label'>): string {
  const base = { 'five-hour': '5-hour window', weekly: 'Weekly limit', 'weekly-model': 'Weekly limit', 'per-minute': 'Per-minute limit', daily: 'Daily limit' }[window.kind]
  return window.label ? `${base} (${window.label})` : base
}

/** A window whose reset time has passed no longer holds what it held: show it as unused and say it was refreshed. */
export function expireWindows(windows: readonly QuotaWindow[], now: number): QuotaWindow[] {
  return windows.map((w) => {
    const left = timeUntil(w.resetsAt, now)
    if (w.source !== 'provider' || left === undefined || left > 0) return w
    const { resetsAt: _gone, used: _used, ...rest } = w
    return { ...rest, usedFraction: 0, status: 'ok', stale: true }
  })
}

/** The daily limit as a window: the larger of the two shares, resetting at the next local midnight. */
export function dailyWindow(line: SpendLine | undefined, now: number): QuotaWindow | undefined {
  const { maxCostUsd, maxTokens } = line?.limit ?? {}
  if (!line || (maxCostUsd === undefined && maxTokens === undefined)) return undefined
  const shares = [maxCostUsd ? line.costUsd / maxCostUsd : undefined, maxTokens ? line.tokens / maxTokens : undefined].filter((n): n is number => n !== undefined)
  const usedFraction = Math.max(...shares)
  const next = new Date(startOfLocalDay(now))
  next.setDate(next.getDate() + 1)
  return {
    kind: 'daily',
    usedFraction,
    used: { costUsd: line.costUsd, tokens: line.tokens },
    limit: { ...(maxCostUsd ? { costUsd: maxCostUsd } : {}), ...(maxTokens ? { tokens: maxTokens } : {}) },
    resetsAt: next.toISOString(),
    status: usedFraction >= 1 ? 'blocked' : usedFraction >= 0.8 ? 'warning' : 'ok',
    source: 'local'
  }
}

/** One provider's allowance: what it last reported (expired windows refreshed) plus the daily limit counted here. */
export function mergeAllowance(
  provider: Pick<ProviderConfig, 'id' | 'name' | 'billing'>,
  snapshot: { windows: readonly QuotaWindow[]; observedAt: number } | undefined,
  line: SpendLine | undefined,
  now: number
): ProviderAllowance {
  const windows = [...expireWindows(snapshot?.windows ?? [], now)]
  const daily = dailyWindow(line, now)
  if (daily) windows.push(daily)
  const tightest = tightestWindow(windows)
  return {
    providerId: provider.id,
    name: provider.name,
    ...(provider.billing ? { billing: provider.billing } : {}),
    windows,
    ...(tightest ? { tightest } : {}),
    ...(snapshot ? { observedAt: snapshot.observedAt } : {})
  }
}
