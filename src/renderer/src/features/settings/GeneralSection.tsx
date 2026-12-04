import { useEffect, useState } from 'react'
import { listedProviders } from '@shared/domain-helpers'
import { parseOptionalPositive } from '@/lib/budget'
import { Field, NumberField, Segmented, Select, Switch } from '@/components/Fields'
import { ErrorState } from '@/components/EmptyState'
import { SkeletonBlock } from '@/components/Skeleton'
import { useAsync, useDebounced } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { api } from '@/api'
import { Icon } from '@/components/Icon'
import { SpendMeters } from '@/components/SpendMeters'
import { useRuns } from '@/state/runs'
import { providerStatusSuffix, useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { InfoTip } from '@/components/InfoTip'

function UiScale({ value }: { value: number }) {
  const [local, setLocal] = useState(value)
  const debounced = useDebounced(local, 350)
  useEffect(() => setLocal(value), [value])
  useEffect(() => {
    if (debounced !== value) void saveSettings({ uiScale: debounced })
    // Only a settled slider position is persisted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced])
  return (
    <div className="row">
      <input
        id="ui-scale"
        type="range"
        className="range"
        min={0.8}
        max={1.5}
        step={0.05}
        value={local}
        aria-valuetext={`${Math.round(local * 100)} percent`}
        onChange={(e) => setLocal(Number(e.target.value))}
      />
      <span className="mono">{Math.round(local * 100)}%</span>
    </div>
  )
}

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
        <input
          id={id}
          className={`input input--number${prefix ? ' limit__input--prefixed' : ''}`}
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

/** Today's use, all providers together and per provider, against their daily limits. Refreshes when a run finishes. */
function TodaySpend() {
  const finished = useRuns((s) => s.finishedTick)
  const settings = useCatalog((s) => s.settings.data)
  const providers = useCatalog((s) => s.providers.data)
  const { data, error, loading, reload } = useAsync(() => api.spend.today(), [finished, settings?.dailyBudgetUsd, settings?.dailyMaxTokens, providers])
  if (error && !data) return <ErrorState title="Could not read today's usage" message={error} onRetry={reload} />
  if (!data) return loading ? <SkeletonBlock rows={2} label="Loading today's usage" /> : null
  return (
    <div className="today-spend" aria-live="polite">
      <h3 className="today-spend__title">Today</h3>
      <div className="today-spend__row">
        <span className="today-spend__name">{data.all.name}</span>
        <SpendMeters line={data.all} />
      </div>
      {data.providers.map((line) => (
        <div key={line.providerId} className="today-spend__row">
          <span className="today-spend__name">{line.name}</span>
          <SpendMeters line={line} />
        </div>
      ))}
      <p className="faint">
        Limits for one provider are set on that provider.{' '}
        <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Open Providers</button>
      </p>
    </div>
  )
}

export function GeneralSection() {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const providers = useCatalog((s) => s.providers.data)
  // Enabled providers that can run work but have no prices: a dollar limit cannot count what they cost.
  const unpriced = listedProviders(providers).filter((p) => p.enabled && (!p.pricing || Object.keys(p.pricing).length === 0))
  const loadSettings = useCatalog((s) => s.loadSettings)

  if (state === 'error' && !settings) return <ErrorState title="Could not load settings" message={error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
  if (!settings) return <SkeletonBlock rows={5} label="Loading settings" />

  return (
    <div className="settings-general stack">
      <section className="card" aria-labelledby="appearance-heading">
        <h2 id="appearance-heading" className="design__heading">Appearance</h2>
        <div className="field">
          <span className="field__label">Theme</span>
          <Segmented
            label="Theme"
            value={settings.theme}
            options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'Follow system' }]}
            onChange={(theme) => void saveSettings({ theme })}
          />
        </div>
        <div className="field">
          <label className="field__label" htmlFor="ui-scale">Interface scale</label>
          <UiScale value={settings.uiScale} />
        </div>
      </section>

      <section className="card" aria-labelledby="defaults-heading">
        <h2 id="defaults-heading" className="design__heading">Defaults and limits</h2>
        <Field label="Default provider" hint="Used by factories that do not pick one." info="Only providers in your Providers list can be chosen. Add more with Add provider in Settings → Providers.">
          {(id) => (
            <Select id={id} value={settings.defaultProviderId ?? ''} onChange={(e) => void saveSettings({ defaultProviderId: e.target.value || undefined })}>
              <option value="">None</option>
              {listedProviders(providers).map((p) => <option key={p.id} value={p.id}>{p.name}{providerStatusSuffix(p)}</option>)}
              {settings.defaultProviderId && !listedProviders(providers).some((p) => p.id === settings.defaultProviderId) ? (
                <option value={settings.defaultProviderId}>{settings.defaultProviderId} (removed)</option>
              ) : null}
            </Select>
          )}
        </Field>
        <Field label="Memory budget (characters)" hint="Maximum amount of memory injected into a prompt through {{memory}}.">
          {(id) => <NumberField id={id} min={0} max={100_000} step={500} value={settings.memoryBudgetChars} onCommit={(memoryBudgetChars) => void saveSettings({ memoryBudgetChars })} />}
        </Field>
        <Field label="Runs kept in history" hint="Oldest runs are pruned beyond this. 0 keeps everything.">
          {(id) => <NumberField id={id} min={0} max={100_000} step={50} value={settings.maxRunsKept} onCommit={(maxRunsKept) => void saveSettings({ maxRunsKept })} />}
        </Field>
      </section>

      <section className="card" aria-labelledby="daily-heading">
        <h2 id="daily-heading" className="design__heading">Daily limits</h2>
        <p className="muted">
          Counted from local midnight, all providers together.{' '}
          <InfoTip topic="daily limits" text="A run is refused when a limit it would use is already reached, and the Run tab warns when one more run of a factory is likely to pass one, judging by that factory's recent runs. Cost needs provider pricing; tokens are always counted." />
        </p>
        <div className="form-row">
          <Field label="Daily budget (USD)" hint="Estimated cost of all runs today. Empty means no limit.">
            {(id) => <DailyLimitInput id={id} label="The daily budget" prefix="$" value={settings.dailyBudgetUsd} onSave={(dailyBudgetUsd) => void saveSettings({ dailyBudgetUsd })} />}
          </Field>
          <Field label="Daily tokens" hint="Input and output tokens of all runs today, priced or not. Empty means no limit.">
            {(id) => <DailyLimitInput id={id} label="The daily token limit" integer value={settings.dailyMaxTokens} onSave={(dailyMaxTokens) => void saveSettings({ dailyMaxTokens })} />}
          </Field>
        </div>
        {settings.dailyBudgetUsd !== undefined && unpriced.length > 0 ? (
          <div className="callout callout--warning" role="note">
            <Icon name="alert" size={16} />
            <div className="callout__body">
              <div className="callout__title">The dollar limit does not count everything yet</div>
              {unpriced.map((p) => p.name).join(', ')} {unpriced.length === 1 ? 'has' : 'have'} no prices, so {unpriced.length === 1 ? 'its' : 'their'} runs are not counted against the budget.
              Add prices on the provider (Settings → Providers → Pricing), or use a daily token limit instead, which always counts.
            </div>
          </div>
        ) : null}
        <TodaySpend />
      </section>

      <section className="card" aria-labelledby="scheduler-heading">
        <h2 id="scheduler-heading" className="design__heading">Scheduled runs</h2>
        <Switch
          checked={settings.schedulerEnabled}
          onChange={(schedulerEnabled) => void saveSettings({ schedulerEnabled })}
          label="Run scheduled factories"
          description="Master switch for every factory schedule."
          info="Scheduled runs only fire while Forgeloop is open, and command steps still need trusted commands or wait for your approval."
        />
      </section>
    </div>
  )
}
