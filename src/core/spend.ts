import { modelLevels } from '@shared/domain-helpers'
import type { Factory, ModelChoice, ProviderConfig, ProviderTierModels, Run, RunSummary, Settings } from '@shared/domain'
import {
  ESTIMATE_SAMPLE,
  checkDailyLimits,
  estimateNextRun,
  plannedProviders,
  spendReport,
  startOfLocalDay,
  type SpendForecast,
  type SpendReport,
  type SpendRun
} from '@shared/spend'
import { AppError } from './errors'
import type { RunStore } from './store/stores'

export interface SpendServiceDeps {
  runs: Pick<RunStore, 'list' | 'get'>
  providers(): Promise<ProviderConfig[]>
  settings(): Promise<Settings>
  getFactory(id: string): Promise<Factory | null>
  /** The provider a step with no provider at any layer would get (the first ready one), if any. */
  firstUsableProvider(): Promise<string | undefined>
  /** Model calls made around runs today (scoring, ADR-0147): they count against the daily limits. */
  extraSpend?(): Promise<SpendRun[]>
  now?(): number
}

export interface SpendService {
  today(): Promise<SpendReport>
  forecast(options: { factoryId: string; providerId?: string; model?: string }): Promise<SpendForecast>
  /**
   * The start guard (ADR-0017, ADR-0028): refuses when a daily limit the run would draw on is already reached, all
   * providers together or one of the providers the run will call. `providerTierModels` are the tier tables the run freezes.
   */
  assertCanStart(factory: Factory, override: ModelChoice, providerTierModels?: ProviderTierModels): Promise<void>
}

const FINISHED = new Set<Run['status']>(['succeeded', 'failed', 'cancelled'])
const MAX_CACHED_RUNS = 500

const optionalString = (value: unknown, label: string): string | undefined => {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || value.length > 200) throw new AppError(`Invalid ${label}.`, 'invalid')
  return value
}

export function createSpendService(deps: SpendServiceDeps): SpendService {
  const now = (): number => deps.now?.() ?? Date.now()

  // A finished run never changes its usage, so keep only what the spend maths reads (not the step output) and skip
  // the disk next time. Every guard, forecast and Settings page used to re-read and re-parse each of today's runs.
  const finishedRuns = new Map<string, SpendRun & Pick<Run, 'status'>>()

  const slimRun = (run: Run): SpendRun & Pick<Run, 'status'> => ({
    startedAt: run.startedAt,
    status: run.status,
    stepRuns: run.stepRuns.map((s) => ({ providerId: s.providerId, usage: s.usage, startedAt: s.startedAt }))
  })

  const fullRuns = async (summaries: RunSummary[]): Promise<(SpendRun & Pick<Run, 'status'>)[]> => {
    const runs = await Promise.all(
      summaries.map(async (s) => {
        const known = finishedRuns.get(s.id)
        if (known) return known
        const run = await deps.runs.get(s.id)
        if (!run) return null
        const slim = slimRun(run)
        if (FINISHED.has(run.status)) {
          finishedRuns.set(s.id, slim)
          if (finishedRuns.size > MAX_CACHED_RUNS) finishedRuns.delete(finishedRuns.keys().next().value as string)
        }
        return slim
      })
    )
    return runs.filter((r): r is NonNullable<typeof r> => r !== null)
  }

  const today = async (): Promise<SpendReport> => {
    const since = startOfLocalDay(now())
    const todays = (await deps.runs.list()).filter((r) => r.startedAt >= since)
    const [runs, providers, settings, extra] = await Promise.all([fullRuns(todays), deps.providers(), deps.settings(), deps.extraSpend?.() ?? Promise.resolve([])])
    return spendReport({ runs, extra, providers, settings, now: now() })
  }

  const providerIdsFor = async (
    factory: Factory, override: ModelChoice, providerTierModels: ProviderTierModels | undefined, providers: ProviderConfig[], settings: Settings
  ): Promise<string[]> => {
    const planned = plannedProviders({ factory, override, providerTierModels, levels: modelLevels(settings.modelLevels), defaultProviderId: settings.defaultProviderId, providers })
    if (!planned.auto) return planned.providerIds
    const first = await deps.firstUsableProvider()
    return first ? [...new Set([...planned.providerIds, first])] : planned.providerIds
  }

  return {
    today,

    async forecast(options) {
      if (typeof options !== 'object' || options === null) throw new AppError('Invalid request.', 'invalid')
      const factoryId = optionalString(options.factoryId, 'factory id')
      if (!factoryId) throw new AppError('Factory not found.', 'not-found')
      const override: ModelChoice = {
        ...(optionalString(options.providerId, 'provider id') ? { providerId: options.providerId } : {}),
        ...(optionalString(options.model, 'model') ? { model: options.model } : {})
      }
      const factory = await deps.getFactory(factoryId)
      if (!factory) throw new AppError('Factory not found.', 'not-found')
      const [report, providers, settings, all] = await Promise.all([today(), deps.providers(), deps.settings(), deps.runs.list()])

      // Read only the runs the estimate can use: succeeded ones when there are any, else any finished run that used a model.
      const mine = all.filter((r) => r.factoryId === factory.id && FINISHED.has(r.status) && r.usage.inputTokens + r.usage.outputTokens > 0)
      const succeeded = mine.filter((r) => r.status === 'succeeded')
      const sample = (succeeded.length > 0 ? succeeded : mine).slice(0, ESTIMATE_SAMPLE)
      const estimate = estimateNextRun(await fullRuns(sample), providers)

      const providerIds = await providerIdsFor(factory, override, settings.providerTierModels, providers, settings)
      return { report, estimate, providerIds, check: checkDailyLimits(report, { providerIds, estimate }) }
    },

    async assertCanStart(factory, override, providerTierModels) {
      const [report, providers, settings] = await Promise.all([today(), deps.providers(), deps.settings()])
      const providerIds = await providerIdsFor(factory, override, providerTierModels, providers, settings)
      const { blocking } = checkDailyLimits(report, { providerIds })
      if (blocking.length > 0) throw new AppError(blocking.map((b) => b.message).join(' '), 'invalid')
    }
  }
}
