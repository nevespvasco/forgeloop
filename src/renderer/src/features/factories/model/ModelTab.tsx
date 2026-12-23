import { useMemo, useState } from 'react'
import { Collapse } from 'aifactory-ui'
import { BUILT_IN_PRESETS } from '@shared/domain-helpers'
import type { SavedPreset } from '@shared/domain'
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
import { Callout } from '@/components/Callout'
import { Field, Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { MoreOptions } from '@/components/MoreOptions'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { SettingsBlock } from '@/components/SettingsList'
import { addPreset } from '@/features/models/presetActions'
import { PresetEditorDialog } from '@/features/models/PresetEditorDialog'
import { SuggestTiersDialog } from '@/features/models/SuggestTiersDialog'
import { describeBlocker, runBlockers } from '@/lib/factoryFlow'
import { applyPresetToFactory, tierOptionLabel } from '@/lib/modelStrategy'
import { prefKey, readPref } from '@/lib/storageKeys'
import { useLevels } from '@/lib/useLevels'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { SaveAsDefault } from '../SaveAsDefault'
import type { FactoryDraft } from '../useFactoryDraft'
import { providerNotes } from './providerNotes'
import { StepModelTable } from './StepModelTable'
import { useStepPlan } from './useStepPlan'
import './model.css'

const TABLE_OPEN = 'models.advanced'

const PRESET_HINT = {
  economy: 'A balanced model plans and reviews; the fast, cheap one does the rest.',
  balanced: 'The most capable model plans and reviews, a balanced one writes and tests, the fast one writes docs.',
  quality: 'The most capable model for every step, except docs on a balanced one.',
  single: 'The same model for every step.',
  custom: 'Some steps have a level set by hand. Pick a preset to set them all again.',
  saved: 'One of your presets.'
} as const

/** The lines of the confirmation shown before a preset replaces levels someone set by hand. */
export function describePresetChanges(changes: readonly PresetChange[], name: string): string {
  const lines = changes.slice(0, 12).map((c) => `• ${c.parent ? `${c.parent} › ` : ''}${c.title}: ${tierOptionLabel(c.from)} → ${tierOptionLabel(c.to)}`)
  if (changes.length > lines.length) lines.push(`• …and ${changes.length - lines.length} more`)
  return `The ${name} preset changes the level of ${changes.length === 1 ? 'this step' : `these ${changes.length} steps`}:\n\n${lines.join('\n')}`
}

/**
 * The Models tab: a preset (or one model for every step), the provider, then what each step will use, read-only (ADR-0059). A preset holds
 * the level of each kind of step and the model of each level; it is made in Settings → Models, or here with "Customize…", which saves a new
 * one and switches to it. `template`: a template keeps the preset but never a provider or a model of its own.
 */
export function ModelSectionBody({ draft, template = false }: { draft: FactoryDraft; template?: boolean }) {
  const { factory } = draft
  return factory ? <Models factory={factory} update={draft.update} template={template} /> : null
}

function Models({ factory, update, template }: { factory: NonNullable<FactoryDraft['factory']>; update: FactoryDraft['update']; template: boolean }) {
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const saved = settings?.savedPresets
  const [suggesting, setSuggesting] = useState(false)
  const [customizing, setCustomizing] = useState(false)
  const [open, setOpen] = useState(() => readPref(window.localStorage, TABLE_OPEN) !== '0')
  const single = factory.modelStrategy === 'single'
  const matched = useMemo(() => matchingPreset(factory.steps, factory.modelPreset, saved), [factory.steps, factory.modelPreset, saved])
  const value = single ? 'single' : matched
  // What a run will use: the models of the saved preset the factory follows replace the factory's own rows.
  const effective = useMemo(() => withPresetModels(factory, saved, settings?.builtInPresetModels), [factory, saved, settings])
  const ownRows = effective === factory && !!factory.tierModels && Object.keys(factory.tierModels).length > 0
  // A provider this factory's runs would call that was deleted or switched off: said here, and the run waits for another one.
  const blockers = useMemo(() => (template ? [] : runBlockers(factory, providers, settings)), [template, factory, providers, settings])
  const levels = useLevels()
  const rows = useStepPlan(factory)
  const notes = useMemo(() => (template ? [] : providerNotes(rows, providers)), [template, rows, providers])

  const toggleTable = (): void => {
    const next = !open
    setOpen(next)
    window.localStorage.setItem(prefKey(TABLE_OPEN), next ? '1' : '0')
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
    // Replacing levels someone set by hand asks first, with the list of what changes; moving between presets does not.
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

  return (
    <>
      <SettingsBlock title="Models">
        <Field label="Preset" hint={hint} info="A preset gives each kind of step a level (such as most capable, balanced or fast) and can name a model for each level. A factory follows its preset: change the preset in Settings and every factory on it changes.">
          {(id) => (
            <div className="models-preset">
              <Select id={id} value={value} onChange={(e) => void choose(e.target.value)}>
                {BUILT_IN_PRESETS.map((preset) => <option key={preset} value={preset}>{PRESET_LABELS[preset]}</option>)}
                <option value="single">One model for every step</option>
                {(saved ?? []).length > 0 ? (
                  <optgroup label="Your presets">
                    {(saved ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </optgroup>
                ) : null}
                {value === 'custom' ? <option value="custom" disabled>Custom (levels set by hand)</option> : null}
              </Select>
              <Button disabled={single} onClick={() => setCustomizing(true)}>Customize…</Button>
            </div>
          )}
        </Field>
        {template ? (
          <p className="field__hint">The provider is chosen in each factory made from this template.</p>
        ) : (
          <ProviderModelPicker
            inheritLabel="App default"
            // One model for every step names it here; a preset leaves the model to the provider's model for each level (Settings → Models).
            hideModel={!single}
            value={{ providerId: factory.providerId, model: factory.model }}
            onChange={(choice) => update((f) => ({ ...f, providerId: choice.providerId, model: choice.model }))}
          />
        )}
        {blockers.length > 0 ? (
          <Callout tone="danger" role="alert" icon={<Icon name="alert" size={16} />}>
            {blockers.map((b) => describeBlocker(b, providers, levels)).join(' ')} Runs wait until then.
          </Callout>
        ) : null}
        {notes.map((note) => (
          <p key={note.providerId} className={`field__hint${note.ignored ? ' field__hint--warning' : ''}`} role="note">
            {note.text}
            {note.ignored ? <> <Link to={{ page: 'settings', section: 'providers' }}>Open its settings</Link></> : null}
          </p>
        ))}
        {ownRows ? (
          <p className="field__hint" role="note">
            This {template ? 'template' : 'factory'} names its own model for some levels (from a template or an import).{' '}
            <button type="button" className="link-button" onClick={() => update((f) => { const { tierModels: _own, ...rest } = f; return rest })}>Remove them</button>
          </p>
        ) : null}
      </SettingsBlock>

      <section className="models-plan">
        <h2 className="models-plan__title" id="step-models-heading">
          <button type="button" className="models-plan__toggle" aria-expanded={open} aria-controls="models-plan" onClick={toggleTable}>
            <Icon name="chevronRight" size={14} className="models-plan__chevron" />
            What each step will use
          </button>
        </h2>
        <Collapse open={open} id="models-plan">
          <div className="models-plan__body">
            <StepModelTable rows={rows} single={single} labelledBy="step-models-heading" />
            {rows.length > 0 ? <p className="field__hint">To give one step another model, open it in the Steps tab.</p> : null}
          </div>
        </Collapse>
      </section>

      <MoreOptions>
        <div className="models-more">
          {single ? null : <Button size="sm" icon="sparkles" onClick={() => setSuggesting(true)}>Suggest levels with AI…</Button>}
          <Link to={{ page: 'settings', section: 'models' }}>Edit presets in Settings</Link>
          {template ? null : <SaveAsDefault factory={factory} section="model" />}
        </div>
      </MoreOptions>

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
    </>
  )
}
