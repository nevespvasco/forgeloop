import { listedProviders } from '@shared/domain-helpers'
import { AllowanceMeter } from '@/components/AllowanceMeter'
import { Card, CardHeader } from '@/components/Card'
import { ErrorState } from '@/components/EmptyState'
import { Field } from '@/components/Fields'
import { LimitInput } from '@/components/LimitInput'
import { SectionHeading } from '@/components/SectionHeading'
import { SkeletonBlock } from '@/components/Skeleton'
import { SpendMeters } from '@/components/SpendMeters'
import { api } from '@/api'
import { useAsync } from '@/lib/hooks'
import { useCatalog } from '@/state/catalog'
import { useRuns } from '@/state/runs'
import { saveSettings } from '@/state/theme'
import { Callout } from './Callout'

/** Each provider's allowance windows and when they reset, refreshed when a run finishes (a subscription reports its limits then). */
function Allowances() {
  const finished = useRuns((s) => s.finishedTick)
  const providers = useCatalog((s) => s.providers.data)
  const { data, error, reload } = useAsync(() => api.spend.allowance(), [finished, providers])
  if (error && !data) return <ErrorState compact title="Could not read the allowances" message={error} onRetry={reload} />
  if (!data) return <SkeletonBlock rows={2} label="Loading allowances" />
  if (data.length === 0) return null
  return (
    <div className="overview__allowances" aria-live="polite">
      <SectionHeading as="h3" size="overline">Allowance</SectionHeading>
      {data.map((a) => (
        <AllowanceMeter key={a.providerId} allowance={a} showName />
      ))}
    </div>
  )
}

/** Today's use of all providers together against the limits, refreshed when a run finishes. */
function TodaySpend() {
  const finished = useRuns((s) => s.finishedTick)
  const settings = useCatalog((s) => s.settings.data)
  const providers = useCatalog((s) => s.providers.data)
  const { data, error, reload } = useAsync(() => api.spend.today(), [finished, settings?.dailyBudgetUsd, settings?.dailyMaxTokens, providers])
  if (error && !data) return <ErrorState compact title="Could not read today's usage" message={error} onRetry={reload} />
  if (!data) return <SkeletonBlock rows={2} label="Loading today's usage" />
  return (
    <div className="overview__today" aria-live="polite">
      <SectionHeading as="h3" size="overline">Today</SectionHeading>
      <SpendMeters line={data.all} />
    </div>
  )
}

/**
 * The top of Settings → Providers: what all providers together used today, and the limits that apply to them, editable
 * in place. A single provider's own limits live on that provider's Cost & limits tab.
 */
export function ProvidersOverview() {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)
  const providers = useCatalog((s) => s.providers.data)
  // Enabled providers that can run work but have no prices: a dollar limit cannot count what they cost.
  const unpriced = listedProviders(providers).filter((p) => p.enabled && (!p.pricing || Object.keys(p.pricing).length === 0))
  if (!settings) {
    return state === 'error' ? (
      <ErrorState compact title="Could not load settings" message={error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
    ) : (
      <SkeletonBlock rows={3} label="Loading usage and limits" />
    )
  }

  return (
    <Card className="overview" aria-labelledby="overview-heading">
      <CardHeader
        id="overview-heading"
        title="Usage and daily limits"
        topic="daily limits"
        tip="Counted from local midnight, all providers together. Limits for one provider are set on that provider. A run is refused when a limit it would use is already reached, and the Task tab warns when one more run of a factory is likely to pass one, judging by that factory's recent runs. Cost needs provider pricing; tokens are always counted."
      />
      <div className="overview__grid">
        <TodaySpend />
        <Allowances />
        <div className="overview__limits">
          <SectionHeading as="h3" size="overline">Limits for all providers</SectionHeading>
          <div className="form-row">
            <Field label="Daily budget (USD)" hint="Estimated cost of all runs today. Empty means no limit.">
              {(id) => <LimitInput id={id} label="The daily budget" prefix="$" placeholder="No limit" value={settings.dailyBudgetUsd} onCommit={(dailyBudgetUsd) => void saveSettings({ dailyBudgetUsd })} />}
            </Field>
            <Field label="Daily tokens" hint="Input and output tokens of all runs today. Empty means no limit.">
              {(id) => <LimitInput id={id} label="The daily token limit" integer placeholder="No limit" value={settings.dailyMaxTokens} onCommit={(dailyMaxTokens) => void saveSettings({ dailyMaxTokens })} />}
            </Field>
          </div>
        </div>
      </div>
      {settings.dailyBudgetUsd !== undefined && unpriced.length > 0 ? (
        <Callout tone="warning" role="note" title="The dollar limit does not count everything yet">
          {unpriced.map((p) => p.name).join(', ')} {unpriced.length === 1 ? 'has' : 'have'} no prices, so {unpriced.length === 1 ? 'its' : 'their'} runs are not counted against the budget.
          Add prices on the provider (its Cost &amp; limits tab), or use a daily token limit instead, which always counts.
        </Callout>
      ) : null}
    </Card>
  )
}
