import { useMemo, useState } from 'react'
import { BUILT_IN_PRESETS, isProviderAdded, MAX_SAVED_PRESETS, newId, type ModelTier } from '@shared/domain-helpers'
import type { Factory, SavedPreset } from '@shared/domain'
import { firstReadyProvider } from '@shared/model-strategy'
import {
  applyPresetTiers,
  deriveKindTiers,
  isBuiltInPreset,
  matchingPreset,
  PRESET_LABELS,
  presetKindTiers,
  presetName,
  presetTierChanges,
  type PresetChange
} from '@shared/model-presets'
import { Button } from '@/components/Button'
import { Collapse } from '@/components/Collapse'
import { Field, Select } from '@/components/Fields'
import { InfoTip } from '@/components/InfoTip'
import { setStepTier, tierOptionLabel } from '@/lib/modelStrategy'
import { prefKey, readPref } from '@/lib/storageKeys'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'
import { ProviderTierTableEditor } from './ProviderTierTableEditor'
import { SavePresetDialog } from './SavePresetDialog'
import { StepModelTable } from './StepModelTable'
import { SuggestTiersDialog } from './SuggestTiersDialog'
import { TierModelsEditor } from './TierModelsEditor'

interface Props {
  factory: Factory
  update(recipe: (factory: Factory) => Factory): void
}

const ADVANCED = 'models.advanced'

const PRESET_HINT = {
  economy: 'Plan and review on a balanced model, everything else on the fast, cheap one.',
  balanced: 'Plan and review on the most capable model, writing and testing on a balanced one, docs on the fast one.',
  quality: 'The most capable model for every step, except docs on a balanced one.',
  single: 'Every step uses the default provider and model above. Tiers are ignored.',
  custom: 'The steps’ tiers match no preset: some were set by hand. Pick a preset to set them all again.',
  saved: 'A preset you saved: each kind of step gets the tier it had when you saved it.'
} as const

/** The lines of the confirmation shown before a preset replaces tiers someone set by hand. */
export function describePresetChanges(changes: readonly PresetChange[], name: string): string {
  const lines = changes.slice(0, 12).map((c) => `• ${c.parent ? `${c.parent} › ` : ''}${c.title}: ${tierOptionLabel(c.from)} → ${tierOptionLabel(c.to)}`)
  if (changes.length > lines.length) lines.push(`• …and ${changes.length - lines.length} more`)
  return `The ${name} preset changes the tier of ${changes.length === 1 ? 'this step' : `these ${changes.length} steps`}:\n\n${lines.join('\n')}`
}

/**
 * Task tab: pick a preset (or one model for every step) and, behind "Advanced", see and change what each step will use,
 * the provider's model per tier and this factory's own overrides (ADR-0025, ADR-0037, ADR-0051).
 */
export function ModelStrategyCard({ factory, update }: Props) {
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const saved = settings?.savedPresets
  const [suggesting, setSuggesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [advanced, setAdvanced] = useState(() => readPref(window.localStorage, ADVANCED) === '1')
  const single = factory.modelStrategy === 'single'
  const matched = useMemo(() => matchingPreset(factory.steps, factory.modelPreset, saved), [factory.steps, factory.modelPreset, saved])
  const value = single ? 'single' : matched
  const usable = providers.filter((p) => p.enabled && isProviderAdded(p))
  const firstReady = firstReadyProvider(providers)
  const tableProvider = providers.find((p) => p.id === (factory.providerId ?? settings?.defaultProviderId) && p.enabled) ?? providers.find((p) => p.id === firstReady?.id)

  const toggleAdvanced = (): void => {
    const next = !advanced
    setAdvanced(next)
    window.localStorage.setItem(prefKey(ADVANCED), next ? '1' : '0')
  }

  const choose = async (next: string): Promise<void> => {
    if (next === value || next === 'custom') return
    if (next === 'single') {
      update((f) => ({ ...f, modelStrategy: 'single' }))
      return
    }
    const kindTiers = presetKindTiers(next, saved)
    const name = presetName(next, saved)
    const changes = presetTierChanges(factory.steps, kindTiers)
    // Replacing tiers someone set by hand asks first, with the list of what changes; moving between presets does not.
    if (matched === 'custom' && changes.length > 0) {
      const ok = await confirm({ title: `Use the ${name} preset?`, message: describePresetChanges(changes, name), confirmLabel: 'Use preset' })
      if (!ok) return
    }
    const savedPreset = saved?.find((p) => p.id === next)
    const providerId = savedPreset?.providerId && providers.some((p) => p.id === savedPreset.providerId && p.enabled) ? savedPreset.providerId : undefined
    update((f) => {
      const { modelStrategy: _strategy, ...rest } = f
      const base = providerId ? { ...rest, providerId, model: undefined } : rest
      return { ...base, modelPreset: next, steps: applyPresetTiers(f.steps, kindTiers, name) }
    })
  }

  const savePreset = (name: string): void => {
    const preset: SavedPreset = {
      id: newId('preset'),
      name,
      kindTiers: deriveKindTiers(factory.steps),
      ...(factory.providerId ? { providerId: factory.providerId } : {}),
      createdAt: Date.now()
    }
    setSaving(false)
    void saveSettings({ savedPresets: [...(saved ?? []), preset].slice(0, MAX_SAVED_PRESETS) }).then((result) => {
      if (!result) return
      update((f) => ({ ...f, modelPreset: preset.id }))
      toast.success('Preset saved', `${name} is now in the preset list of every factory.`)
    })
  }

  const hint = single ? PRESET_HINT.single : isBuiltInPreset(value) ? PRESET_HINT[value] : value === 'custom' ? PRESET_HINT.custom : PRESET_HINT.saved
  const overrides = (!!factory.tierModels && Object.keys(factory.tierModels).length > 0) || factory.steps.some((s) => s.providerId || s.model)

  return (
    <section className="card model-strategy" aria-labelledby="model-strategy-heading">
      <div className="model-strategy__head">
        <h2 id="model-strategy-heading" className="design__heading">Model strategy</h2>
        <Button size="sm" variant="ghost" icon={advanced ? 'chevronUp' : 'chevronDown'} aria-expanded={advanced} aria-controls="model-strategy-advanced" onClick={toggleAdvanced}>
          Advanced
        </Button>
      </div>

      <Field label="Preset" hint="Sets how demanding each kind of step is. Which model that means comes from the provider’s table in Settings → Models.">
        {(id) => (
          <Select id={id} value={value} onChange={(e) => void choose(e.target.value)}>
            <option value="single">One model for every step</option>
            {BUILT_IN_PRESETS.map((preset) => (
              <option key={preset} value={preset}>{PRESET_LABELS[preset]}</option>
            ))}
            {(saved ?? []).length > 0 ? (
              <optgroup label="Your presets">
                {(saved ?? []).map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </optgroup>
            ) : null}
            {value === 'custom' ? <option value="custom" disabled>Custom (edited by hand)</option> : null}
          </Select>
        )}
      </Field>
      <p className="muted">
        {hint}{' '}
        <InfoTip
          topic="model presets"
          text="A preset only sets each step's tier (most capable, balanced or fast). Editing a step's tier by hand switches this to Custom. Choosing a preset again replaces those edits after you confirm. New steps start with the preset's tier for their kind."
        />
      </p>
      {overrides ? <p className="faint" role="note">This factory also has overrides of its own (see Advanced). They win over the preset’s model.</p> : null}

      <Collapse open={advanced} id="model-strategy-advanced">
        <div className="model-strategy__advanced">
          <div className="model-strategy__head">
            <h3 id="step-models-heading" className="factory-settings__title">What each step will use</h3>
            <div className="model-strategy__actions">
              {single ? null : <Button size="sm" icon="sparkles" onClick={() => setSuggesting(true)}>Suggest tiers…</Button>}
              <Button size="sm" disabled={single} onClick={() => setSaving(true)}>Save as preset…</Button>
            </div>
          </div>
          <StepModelTable
            factory={factory}
            labelledBy="step-models-heading"
            {...(single ? {} : { onTierChange: (id: string, tier: ModelTier | undefined) => update((f) => ({ ...f, steps: setStepTier(f.steps, id, tier) })) })}
          />

          {single ? null : (
            <>
              <h3 id="provider-tier-models-heading" className="factory-settings__title">
                {tableProvider ? `${tableProvider.name}: model per tier` : 'Model per tier'}{' '}
                <InfoTip topic="the provider's model per tier" text="Shared by every factory that uses this provider (also in Settings → Models). A row left empty uses a model suggested for the tier, or the provider's default." />
              </h3>
              {tableProvider ? (
                <ProviderTierTableEditor
                  provider={tableProvider}
                  value={settings?.providerTierModels?.[tableProvider.id]}
                  onChange={(table) => {
                    const next = { ...(settings?.providerTierModels ?? {}) }
                    if (table) next[tableProvider.id] = table
                    else delete next[tableProvider.id]
                    void saveSettings({ providerTierModels: Object.keys(next).length ? next : undefined })
                  }}
                />
              ) : (
                <p className="faint">{usable.length === 0 ? 'Add and enable a provider in Settings → Providers.' : 'Choose a provider above.'}</p>
              )}
              <h3 id="factory-tier-models-heading" className="factory-settings__title">This factory’s overrides per tier</h3>
              <TierModelsEditor
                labelledBy="factory-tier-models-heading"
                inheritLabel="Provider’s model for the tier"
                value={factory.tierModels}
                onChange={(next) =>
                  update((f) => {
                    const { tierModels: _old, ...rest } = f
                    return next ? { ...rest, tierModels: next } : rest
                  })
                }
              />
            </>
          )}
        </div>
      </Collapse>

      <SuggestTiersDialog open={suggesting} factory={factory} onClose={() => setSuggesting(false)} onApply={(steps) => update((f) => ({ ...f, steps }))} />
      <SavePresetDialog open={saving} taken={(saved ?? []).map((p) => p.name)} count={(saved ?? []).length} onClose={() => setSaving(false)} onSave={savePreset} />
    </section>
  )
}
