import { useEffect, useState } from 'react'
import { formatUsd, listedProviders } from '@shared/domain-helpers'
import type { Settings } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { ErrorState } from '@/components/EmptyState'
import { Field, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { SpendMeters } from '@/components/SpendMeters'
import { parseOptionalPositive } from '@/lib/budget'
import { formatCount } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { useRuns } from '@/state/runs'
import { saveSettings } from '@/state/theme'
import { useFlushOnLeave } from './unsaved'

/** Optional positive limit; empty means none. Saved on blur / Enter when valid, so typing "10" never saves "1" first. */
function DailyLimitInput({ id, value, label, integer, prefix, onSave }: { id: string; value: number | undefined; label: string; integer?: boolean; prefix?: string; onSave(value: number | undefined): void }) {
  const saved = value === undefined ? '' : String(value)
  const [text, setText] = useState(saved)
  const [error, setError] = useState<string>()
  useEffect(() => setText(saved), [saved])
  const commit = (): void => {
    const parsed = parseOptionalPositive(text, { label, integer })
    if (!parsed.ok) return setError(parsed.error)
    setError(undefined)
    if (parsed.value !== value) onSave(parsed.value)
  }
  useFlushOnLeave(commit)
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
            else if (e.key === 'Escape') setText(saved)
          }}
        />
      </div>
      {error ? <p id={`${id}-error`} className="field__error" role="alert">{error}</p> : null}
    </div>
  )
}

/** Today's use of all providers together against the limits, refreshed when a run finishes. */
function TodaySpend() {
  const finished = useRuns((s) => s.finishedTick)
  const settings = useCatalog((s) => s.settings.data)
  const providers = useCatalog((s) => s.providers.data)
  const { data, error, loading, reload } = useAsync(() => api.spend.today(), [finished, settings?.dailyBudgetUsd, settings?.dailyMaxTokens, providers])
  if (error && !data) return <ErrorState compact title="Could not read today's usage" message={error} onRetry={reload} />
  if (!data) return loading ? <SkeletonBlock rows={2} label="Loading today's usage" /> : null
  return (
    <section className="settings-part" aria-live="polite">
      <h3>Used today</h3>
      <SpendMeters line={data.all} />
      <div><Button size="sm" onClick={() => navigate({ page: 'usage' })}>See usage of each provider</Button></div>
    </section>
  )
}

/** The limits in a few words, for their row. */
export function dailyLimitsSummary(settings: Settings | undefined): string {
  const parts = [settings?.dailyBudgetUsd !== undefined && formatUsd(settings.dailyBudgetUsd), settings?.dailyMaxTokens !== undefined && `${formatCount(settings.dailyMaxTokens)} tokens`].filter(Boolean)
  return parts.length > 0 ? `${parts.join(' · ')} per day` : 'No limit'
}

/** The limits all providers share, and how much is used. One provider's own limits are on its Limits tab. */
export function DailyLimits() {
  const settings = useCatalog((s) => s.settings.data)
  const providers = useCatalog((s) => s.providers.data)
  if (!settings) return null
  // Providers that can run work but have no prices: a dollar limit cannot count what they cost.
  const unpriced = listedProviders(providers).filter((p) => p.enabled && (!p.pricing || Object.keys(p.pricing).length === 0))
  return (
    <div className="pane__scroll">
      <div className="pane__body settings-form">
      <div className="form-row">
        <Field label="Cost per day (USD)">
          {(id) => <DailyLimitInput id={id} label="The daily cost limit" prefix="$" value={settings.dailyBudgetUsd} onSave={(dailyBudgetUsd) => void saveSettings({ dailyBudgetUsd })} />}
        </Field>
        <Field label="Tokens per day" hint="Input and output together.">
          {(id) => <DailyLimitInput id={id} label="The daily token limit" integer value={settings.dailyMaxTokens} onSave={(dailyMaxTokens) => void saveSettings({ dailyMaxTokens })} />}
        </Field>
      </div>
      {settings.dailyBudgetUsd !== undefined && unpriced.length > 0 ? (
        <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="The cost limit does not count everything">
          {unpriced.map((p) => p.name).join(', ')} {unpriced.length === 1 ? 'has' : 'have'} no prices, so {unpriced.length === 1 ? 'its' : 'their'} cost is not counted. Add prices on the provider’s Limits tab, or use a token limit.
        </Callout>
      ) : null}
      <TodaySpend />
      </div>
    </div>
  )
}
