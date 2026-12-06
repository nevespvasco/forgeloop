import { useEffect, useRef, useState } from 'react'
import { isProviderAdded } from '@shared/domain-helpers'
import type { ProviderTierModels, SavedPreset } from '@shared/domain'
import { MODEL_STEP_KINDS } from '@shared/domain-helpers'
import { presetKindTiers } from '@shared/model-presets'
import { Button } from '@/components/Button'
import { tierOptionLabel } from '@/lib/modelStrategy'
import { KIND_META } from '@/lib/steps'
import { confirm } from '@/state/confirm'
import { ErrorState } from '@/components/EmptyState'
import { Link } from '@/components/Link'
import { SkeletonBlock } from '@/components/Skeleton'
import { ProviderTierTableEditor } from '@/features/models/ProviderTierTableEditor'
import { useDebounced } from '@/lib/hooks'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { InfoTip } from '@/components/InfoTip'
import { SectionHeading } from '@/components/SectionHeading'

/** Edited locally and saved once typing settles, so a slow save can never overwrite what is being typed. */
function useDraftSetting<T>(saved: T | undefined, save: (value: T | undefined) => void): [T | undefined, (next: T | undefined) => void] {
  const [draft, setDraft] = useState<T | undefined>(saved)
  const dirty = useRef(false)
  useEffect(() => {
    if (!dirty.current) setDraft(saved)
  }, [saved])
  const debounced = useDebounced(draft, 500)
  useEffect(() => {
    if (!dirty.current) return
    dirty.current = false
    save(debounced)
    // `save` is a fresh closure every render; only the settled value matters.
  }, [debounced])
  return [
    draft,
    (next) => {
      dirty.current = true
      setDraft(next)
    }
  ]
}

/** Settings → Models: each provider’s model per difficulty tier. */
export function ModelsSection() {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)
  const providers = useCatalog((s) => s.providers)

  const [tables, setTables] = useDraftSetting<ProviderTierModels>(settings?.providerTierModels, (providerTierModels) => void saveSettings({ providerTierModels }))

  const removePreset = async (preset: SavedPreset): Promise<void> => {
    const ok = await confirm({
      title: `Delete the preset “${preset.name}”?`,
      message: 'Factories that use it keep the tiers their steps have now; they show as Custom or as the preset they match. Nothing else changes.',
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    const rest = (settings?.savedPresets ?? []).filter((p) => p.id !== preset.id)
    void saveSettings({ savedPresets: rest.length ? rest : undefined })
  }
  const usable = providers.data.filter((p) => p.enabled && isProviderAdded(p))

  if (state === 'error' && !settings) return <ErrorState title="Could not load settings" message={error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
  if (!settings || (providers.data.length === 0 && providers.state !== 'error' && providers.state !== 'ready')) return <SkeletonBlock rows={7} label="Loading model strategy" />

  return (
    <div className="stack">
      {providers.state === 'error' && providers.data.length === 0 ? (
        <p className="field__error" role="alert">Could not load providers: {providers.error ?? 'unknown error'}.</p>
      ) : null}
      <section className="card" aria-labelledby="tier-models-heading">
        <SectionHeading
          as="h2"
          id="tier-models-heading"
          className="design__heading"
          topic="the model per tier"
          tip="Each provider has three rows: the model for hard steps, for ordinary ones and for easy ones. A step's tier comes from the factory's preset, the Steps tab, the planner or Suggest tiers. A row left empty uses the model suggested for that tier, or the provider's default. Applies to every factory whose strategy is Per step, unless the factory overrides that tier or the step names a model. Loops that escalate use Most capable for their later passes."
        >
          Models per tier, for each provider
        </SectionHeading>
        {usable.length === 0 ? (
          <p className="faint">Add and enable a provider in <Link to={{ page: 'settings', section: 'providers' }}>Providers</Link> to choose its models.</p>
        ) : (
          usable.map((provider) => (
            <div key={provider.id} className="stack">
              <h3 className="factory-settings__title">{provider.name}</h3>
              <ProviderTierTableEditor
                provider={provider}
                value={tables?.[provider.id]}
                onChange={(table) => {
                  const next = { ...(tables ?? {}) }
                  if (table) next[provider.id] = table
                  else delete next[provider.id]
                  setTables(Object.keys(next).length ? next : undefined)
                }}
              />
            </div>
          ))
        )}
      </section>
      <section className="card" aria-labelledby="saved-presets-heading">
        <h2 id="saved-presets-heading" className="design__heading">Saved presets</h2>
        {(settings.savedPresets ?? []).length === 0 ? (
          <p className="faint">None yet. In a factory, open Model strategy → Advanced → Save as preset to keep its tiers and use them in other factories.</p>
        ) : (
          <ul className="kind-models__rows" aria-labelledby="saved-presets-heading">
            {(settings.savedPresets ?? []).map((preset) => (
              <li key={preset.id} className="kind-models__row">
                <div className="kind-models__kind">
                  <span className="kind-models__name">{preset.name}</span>
                  <span className="faint kind-models__tier">{providers.data.find((p) => p.id === preset.providerId)?.name ?? 'Any provider'}</span>
                </div>
                <div className="row">
                  <span className="muted">{presetSummary(preset)}</span>
                  <span className="spacer" />
                  <Button size="sm" variant="ghost" icon="trash" aria-label={`Delete preset ${preset.name}`} onClick={() => void removePreset(preset)}>Delete</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="card" aria-labelledby="models-order-heading">
        <h2 id="models-order-heading" className="design__heading">How a step’s model is chosen</h2>
        <ol className="models-order">
          <li>The step’s own provider or model override (Steps tab, inside the step).</li>
          <li>The provider or model picked when starting the run.</li>
          <li>The factory’s row for the step’s tier (Task tab → Model strategy → Advanced).</li>
          <li>The factory’s provider, then the app default provider, then the first ready provider.</li>
          <li>With that provider, the model for the step’s tier (the table above), else a model that suits the tier, else the factory’s model, else the provider’s default.</li>
        </ol>
        <p className="faint">A step left on Auto uses the tier its kind usually needs (plan and review most capable, document fast…). With the strategy set to one model for every step, tiers are ignored.</p>
        <p className="faint">
          Providers are set up in <Link to={{ page: 'settings', section: 'providers' }}>Providers</Link>.{' '}
          <InfoTip topic="model mappings" text="A factory row whose provider was deleted or disabled is skipped. Runs keep a copy of these tables, so a resume or re-run uses the same models. The Task tab of each factory shows which model every step will use and why." />
        </p>
      </section>
    </div>
  )
}

/** "Plan Most capable · Generate Balanced…": the tier each kind of step gets from a saved preset. */
function presetSummary(preset: SavedPreset): string {
  const tiers = presetKindTiers(preset.id, [preset])
  return MODEL_STEP_KINDS.map((kind) => `${KIND_META[kind].label} ${tierOptionLabel(tiers[kind]).toLowerCase()}`).join(' · ')
}
