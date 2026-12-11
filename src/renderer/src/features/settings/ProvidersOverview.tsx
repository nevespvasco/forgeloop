import { useEffect, useState } from 'react'
import { listedProviders } from '@shared/domain-helpers'
import { parseOptionalPositive } from '@/lib/budget'
import { Field, TextInput } from '@/components/Fields'
import { ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { SectionHeading } from '@/components/SectionHeading'
import { SkeletonBlock } from '@/components/Skeleton'
import { AllowanceMeter } from '@/components/AllowanceMeter'
import { SpendMeters } from '@/components/SpendMeters'
import { useAsync } from '@/lib/hooks'
import { api } from '@/api'
import { useRuns } from '@/state/runs'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { Card } from '@/components/Card'

/** Optional positive limit; empty means none. Saved on blur / Enter when valid, so typing "10" never saves "1" first. */
function DailyLimitInput({ id, value, label, integer, prefix, onSave }: { id: string; value: number | undefined; label: string; integer?: boolean; prefix?: string; onSave(value: number | undefined): void }) {
  const [text, setText] = useState(value === undefined ? '' : String(value))
  const [error, setError] = useState<string>()
  useEffect(() => setText(value === undefined ? '' : String(value)), [value])
  const commit = (): void => {
    const parsed = parseOptionalPositive(text, { label, integer })
    if (!parsed.ok) return setError(parsed.error)
    setError(undefined)
    if (parsed.value !== value) onSave(parsed.value)
  }
  return (
    <div className="limit">
      <div className="limit__control">
        {prefix ? <span className="limit__prefix" aria-hidden="true">{prefix}</span> : null}
        <TextInput
          id={id}
          className={`input--number${prefix ? ' limit__input--prefixed' : ''}`}
          inputMode={integer ? 'numeric' : 'decimal'}
          placeholder="No limit"
          value={text}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit()
            else if (e.key === 'Escape') setText(value === undefined ? '' : String(value))
          }}
        />
      </div>
      {error ? <p id={`${id}-error`} className="field__error" role="alert">{error}</p> : null}
    </div>
  )
}

/** Each provider's allowance windows and when they reset, refreshed when a run finishes (a subscription reports its limits then). */
function Allowances() {
  const finished = useRuns((s) => s.finishedTick)
  const providers = useCatalog((s) => s.providers.data)
  const { data, error, loading, reload } = useAsync(() => api.spend.allowance(), [finished, providers])
  if (error && !data) return <ErrorState title="Could not read the allowances" message={error} onRetry={reload} />
  if (!data) return loading ? <SkeletonBlock rows={2} label="Loading allowances" /> : null
  if (data.length === 0) return null
  return (
    <div className="overview__allowances" aria-live="polite">
      <h3 className="overview__label">Allowance</h3>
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
  const { data, error, loading, reload } = useAsync(() => api.spend.today(), [finished, settings?.dailyBudgetUsd, settings?.dailyMaxTokens, providers])
  if (error && !data) return <ErrorState title="Could not read today's usage" message={error} onRetry={reload} />
  if (!data) return loading ? <SkeletonBlock rows={2} label="Loading today's usage" /> : null
  return (
    <div className="overview__today" aria-live="polite">
      <h3 className="overview__label">Today</h3>
      <SpendMeters line={data.all} />
    </div>
  )
}

/**
 * The top of Settings → Providers: what all providers together used today, and the limits that apply to them, editable
 * in place. A single provider's own limits live on that provider's Cost & limits tab.
 */
export function ProvidersOverview() {
  const settings = useCatalog((s) => s.settings.data)
  const providers = useCatalog((s) => s.providers.data)
  // Enabled providers that can run work but have no prices: a dollar limit cannot count what they cost.
  const unpriced = listedProviders(providers).filter((p) => p.enabled && (!p.pricing || Object.keys(p.pricing).length === 0))
  if (!settings) return null

  return (
    <Card as="section" className="overview" aria-labelledby="overview-heading">
      <SectionHeading as="h2" id="overview-heading" className="design__heading" topic="daily limits" tip="Counted from local midnight, all providers together. Limits for one provider are set on that provider. A run is refused when a limit it would use is already reached, and the Task tab warns when one more run of a factory is likely to pass one, judging by that factory's recent runs. Cost needs provider pricing; tokens are always counted.">Usage and daily limits</SectionHeading>
      <div className="overview__grid">
        <TodaySpend />
        <Allowances />
        <div className="overview__limits">
          <h3 className="overview__label">Limits for all providers</h3>
          <div className="form-row">
            <Field label="Daily budget (USD)" hint="Estimated cost of all runs today. Empty means no limit.">
              {(id) => <DailyLimitInput id={id} label="The daily budget" prefix="$" value={settings.dailyBudgetUsd} onSave={(dailyBudgetUsd) => void saveSettings({ dailyBudgetUsd })} />}
            </Field>
            <Field label="Daily tokens" hint="Input and output tokens of all runs today. Empty means no limit.">
              {(id) => <DailyLimitInput id={id} label="The daily token limit" integer value={settings.dailyMaxTokens} onSave={(dailyMaxTokens) => void saveSettings({ dailyMaxTokens })} />}
            </Field>
          </div>
        </div>
      </div>
      {settings.dailyBudgetUsd !== undefined && unpriced.length > 0 ? (
        <div className="callout callout--warning" role="note">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            <div className="callout__title">The dollar limit does not count everything yet</div>
            {unpriced.map((p) => p.name).join(', ')} {unpriced.length === 1 ? 'has' : 'have'} no prices, so {unpriced.length === 1 ? 'its' : 'their'} runs are not counted against the budget.
            Add prices on the provider (its Cost &amp; limits tab), or use a daily token limit instead, which always counts.
          </div>
        </div>
      ) : null}
    </Card>
  )
}
