import { useEffect, useState } from 'react'
import { parseOptionalPositive } from '@/lib/budget'
import { Field, NumberField, Segmented, Select, Switch } from '@/components/Fields'
import { ErrorState } from '@/components/EmptyState'
import { SkeletonBlock } from '@/components/Skeleton'
import { useDebounced } from '@/lib/hooks'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'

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

/** Optional dollar amount; empty means no daily limit. Saved on blur / Enter when valid. */
function DailyBudget({ id, value }: { id: string; value: number | undefined }) {
  const [text, setText] = useState(value === undefined ? '' : String(value))
  const [error, setError] = useState<string>()
  useEffect(() => setText(value === undefined ? '' : String(value)), [value])
  const commit = (): void => {
    const parsed = parseOptionalPositive(text, { label: 'The daily budget' })
    if (!parsed.ok) return setError(parsed.error)
    setError(undefined)
    if (parsed.value !== value) void saveSettings({ dailyBudgetUsd: parsed.value })
  }
  return (
    <div className="limit">
      <div className="limit__control">
        <span className="limit__prefix" aria-hidden="true">$</span>
        <input
          id={id}
          className="input input--number limit__input--prefixed"
          inputMode="decimal"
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

export function GeneralSection() {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const providers = useCatalog((s) => s.providers.data)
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
        <Field label="Default provider" hint="Used by factories that do not pick one.">
          {(id) => (
            <Select id={id} value={settings.defaultProviderId ?? ''} onChange={(e) => void saveSettings({ defaultProviderId: e.target.value || undefined })}>
              <option value="">None</option>
              {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          )}
        </Field>
        <Field label="Memory budget (characters)" hint="Maximum amount of memory injected into a prompt through {{memory}}.">
          {(id) => <NumberField id={id} min={0} max={100_000} step={500} value={settings.memoryBudgetChars} onCommit={(memoryBudgetChars) => void saveSettings({ memoryBudgetChars })} />}
        </Field>
        <Field label="Runs kept in history" hint="Oldest runs are pruned beyond this. 0 keeps everything.">
          {(id) => <NumberField id={id} min={0} max={100_000} step={50} value={settings.maxRunsKept} onCommit={(maxRunsKept) => void saveSettings({ maxRunsKept })} />}
        </Field>
        <Field label="Daily budget (USD)" hint="New runs are refused once today's estimated cost reaches this. Runs without provider pricing are not counted. Empty means no limit.">
          {(id) => <DailyBudget id={id} value={settings.dailyBudgetUsd} />}
        </Field>
      </section>

      <section className="card" aria-labelledby="scheduler-heading">
        <h2 id="scheduler-heading" className="design__heading">Scheduled runs</h2>
        <Switch
          checked={settings.schedulerEnabled}
          onChange={(schedulerEnabled) => void saveSettings({ schedulerEnabled })}
          label="Run scheduled factories"
          description="Master switch for every factory schedule. Scheduled runs only fire while AI Factory is open, and command steps still need trusted commands or wait for your approval."
        />
      </section>
    </div>
  )
}
