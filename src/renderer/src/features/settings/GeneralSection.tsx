import { useEffect, useState } from 'react'
import { Segmented } from '@/components/Fields'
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

export function GeneralSection() {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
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
    </div>
  )
}
