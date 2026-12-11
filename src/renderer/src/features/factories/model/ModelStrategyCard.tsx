import { useMemo, useState } from 'react'
import { CardHeader } from '@nevespvasco/dark-ui-kit'
import { BUILT_IN_PRESETS, modelLevels } from '@shared/domain-helpers'
import type { Factory, SavedPreset } from '@shared/domain'
import {
  deriveKindTiers,
  isBuiltInPreset,
  matchingPreset,
  PRESET_LABELS,
  presetKindTiers,
  presetName,
  presetTierChanges,
  withPresetModels,
  type PresetChange
} from '@shared/model-presets'
import { Button } from '@/components/Button'
import { Collapse } from '@/components/Collapse'
import { Field, Select } from '@/components/Fields'
import { InfoTip } from '@/components/InfoTip'
import { Link } from '@/components/Link'
import { applyPresetToFactory, tierOptionLabel } from '@/lib/modelStrategy'
import { describeBlocker, runBlockers } from '@/lib/factoryFlow'
import { Icon } from '@/components/Icon'
import { prefKey, readPref } from '@/lib/storageKeys'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { addPreset } from '@/features/models/presetActions'
import { PresetEditorDialog } from '@/features/models/PresetEditorDialog'
import { StepModelTable } from './StepModelTable'
import { SuggestTiersDialog } from '@/features/models/SuggestTiersDialog'
import { Card } from '@/components/Card'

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
 * Task tab: pick a preset (or one model for every step). A preset holds the tier of each kind of step and the model of each
 * tier; it is made and edited in Settings → Models, or here with "Customize…", which saves a new preset and switches to it.
 * Behind "What each step will use" the plan of models is read-only (ADR-0059).
 */
export function ModelStrategyCard({ factory, update }: Props) {
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const saved = settings?.savedPresets
  const [suggesting, setSuggesting] = useState(false)
  const [customizing, setCustomizing] = useState(false)
  const [advanced, setAdvanced] = useState(() => readPref(window.localStorage, ADVANCED) === '1')
  const single = factory.modelStrategy === 'single'
  const matched = useMemo(() => matchingPreset(factory.steps, factory.modelPreset, saved), [factory.steps, factory.modelPreset, saved])
  const value = single ? 'single' : matched
  // What a run will use: the models of the saved preset the factory follows replace the factory's own rows.
  const builtInModels = settings?.builtInPresetModels
  const effective = useMemo(() => withPresetModels(factory, saved, builtInModels), [factory, saved, builtInModels])
  const presetNamesModels = effective !== factory
  const ownRows = !presetNamesModels && !!factory.tierModels && Object.keys(factory.tierModels).length > 0
  // A provider this factory's runs would call that was deleted or switched off: said here, and the run waits for another one.
  const blockers = useMemo(() => runBlockers(factory, providers, settings), [factory, providers, settings])
  const levels = useMemo(() => modelLevels(settings?.modelLevels), [settings])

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
    update((f) => applyPresetToFactory(f, next, saved, providers))
  }

  const saveCustomized = (preset: SavedPreset): void => {
    setCustomizing(false)
    void addPreset(preset).then((ok) => {
      if (!ok) return
      // The new preset carries the models, so the factory's own rows are no longer needed.
      update((f) => {
        const { tierModels: _own, ...rest } = applyPresetToFactory(f, preset.id, [...(saved ?? []), preset], providers)
        return rest
      })
      toast.success('Preset saved', `${preset.name} is now in the preset list of every factory.`)
    })
  }

  const hint = single ? PRESET_HINT.single : isBuiltInPreset(value) ? PRESET_HINT[value] : value === 'custom' ? PRESET_HINT.custom : PRESET_HINT.saved
  const modelsLine = single
    ? undefined
    : presetNamesModels
      ? 'The models come from this preset.'
      : ownRows
        ? undefined
        : 'Each level uses the factory’s or app’s provider, with its model for the level (Settings → Models).'

  return (
    <Card as="section" className="model-strategy" aria-label="Model strategy">
      <CardHeader
        icon={<Icon name="sliders" size={18} />}
        title="Model strategy"
        description="How much model each kind of step gets."
        action={
          <Button size="sm" variant="ghost" icon={advanced ? 'chevronUp' : 'chevronDown'} aria-expanded={advanced} aria-controls="model-strategy-advanced" onClick={toggleAdvanced}>
            What each step will use
          </Button>
        }
      />

      <Field label="Preset" hint="Sets how demanding each kind of step is and which model each level uses. Make and edit presets in Settings → Models.">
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
        {hint}{modelsLine ? ` ${modelsLine}` : ''}{' '}
        <InfoTip
          topic="model presets"
          text="A preset sets each step's tier (most capable, balanced or fast) and, when it names them, the model of each tier. Editing a step's tier by hand switches this to Custom. Choosing a preset again replaces those edits after you confirm. New steps start with the preset's tier for their kind. A factory follows its preset: change the preset in Settings and every factory on it changes."
        />
      </p>
      {blockers.length > 0 ? (
        <div className="callout callout--error" role="alert">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            {blockers.map((b) => describeBlocker(b, providers, levels)).join(' ')} Runs wait until then.
          </div>
        </div>
      ) : null}
      {ownRows ? (
        <p className="faint" role="note">
          This factory has its own model for some levels (from a template or an import).{' '}
          <button type="button" className="link-button" onClick={() => update((f) => { const { tierModels: _own, ...rest } = f; return rest })}>Remove them</button>
        </p>
      ) : null}
      {factory.steps.some((s) => s.providerId || s.model) ? <p className="faint" role="note">Some steps name a provider or model of their own (Steps tab). They win over the preset.</p> : null}
      <div className="model-strategy__actions">
        <Button size="sm" disabled={single} onClick={() => setCustomizing(true)}>Customize…</Button>
        <Link to={{ page: 'settings', section: 'models' }}>Edit presets in Settings</Link>
      </div>

      <Collapse open={advanced} id="model-strategy-advanced">
        <div className="model-strategy__advanced">
          <div className="model-strategy__head">
            <h3 id="step-models-heading" className="factory-settings__title">What each step will use</h3>
            <div className="model-strategy__actions">
              {single ? null : <Button size="sm" icon="sparkles" onClick={() => setSuggesting(true)}>Suggest tiers…</Button>}
            </div>
          </div>
          <StepModelTable factory={effective} labelledBy="step-models-heading" />
        </div>
      </Collapse>

      <SuggestTiersDialog open={suggesting} factory={factory} onClose={() => setSuggesting(false)} onApply={(steps) => update((f) => ({ ...f, steps }))} />
      <PresetEditorDialog
        open={customizing}
        mode="customize"
        initial={{ name: '', kindTiers: deriveKindTiers(factory.steps), tierModels: effective.tierModels }}
        taken={(saved ?? []).map((p) => p.name)}
        count={(saved ?? []).length}
        onClose={() => setCustomizing(false)}
        onSave={saveCustomized}
      />
    </Card>
  )
}
