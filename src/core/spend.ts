import type { Factory, KindModels, ModelChoice, ProviderConfig, Run, RunSummary, Settings } from '@shared/domain'
import {
  ESTIMATE_SAMPLE,
  checkDailyLimits,
  estimateNextRun,
  plannedProviders,
  spendReport,
  startOfLocalDay,
  type SpendForecast,
  type SpendReport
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
  now?(): number
}

export interface SpendService {
  today(): Promise<SpendReport>
  forecast(options: { factoryId: string; providerId?: string; model?: string }): Promise<SpendForecast>
  /**
   * The start guard (ADR-0017, ADR-0028): refuses when a daily limit the run would draw on is already reached, all
   * providers together or one of the providers the run will call. `kindModels` is the app mapping the run freezes.
   */
  assertCanStart(factory: Factory, override: ModelChoice, kindModels: KindModels | undefined): Promise<void>
}

const FINISHED = new Set<Run['status']>(['succeeded', 'failed', 'cancelled'])

const optionalString = (value: unknown, label: string): string | undefined => {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || value.length > 200) throw new AppError(`Invalid ${label}.`, 'invalid')
  return value
}

export function createSpendService(deps: SpendServiceDeps): SpendService {
  const now = (): number => deps.now?.() ?? Date.now()

  const fullRuns = async (summaries: RunSummary[]): Promise<Run[]> =>
    (await Promise.all(summaries.map((s) => deps.runs.get(s.id)))).filter((r): r is Run => r !== null)

  const today = async (): Promise<SpendReport> => {
    const since = startOfLocalDay(now())
    const todays = (await deps.runs.list()).filter((r) => r.startedAt >= since)
    const [runs, providers, settings] = await Promise.all([fullRuns(todays), deps.providers(), deps.settings()])
    return spendReport({ runs, providers, settings, now: now() })
  }

  const providerIdsFor = async (factory: Factory, override: ModelChoice, kindModels: KindModels | undefined, providers: ProviderConfig[], settings: Settings): Promise<string[]> => {
    const planned = plannedProviders({ factory, override, appKindModels: kindModels, defaultProviderId: settings.defaultProviderId, providers })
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

      const providerIds = await providerIdsFor(factory, override, settings.kindModels, providers, settings)
      return { report, estimate, providerIds, check: checkDailyLimits(report, { providerIds, estimate }) }
    },

    async assertCanStart(factory, override, kindModels) {
      const [report, providers, settings] = await Promise.all([today(), deps.providers(), deps.settings()])
      const providerIds = await providerIdsFor(factory, override, kindModels, providers, settings)
      const { blocking } = checkDailyLimits(report, { providerIds })
      if (blocking.length > 0) throw new AppError(blocking.map((b) => b.message).join(' '), 'invalid')
    }
  }
}
