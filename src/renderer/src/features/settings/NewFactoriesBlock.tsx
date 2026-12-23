import type { FactoryDefaults, Settings } from '@shared/domain'
import { BUILT_IN_PRESETS } from '@shared/domain-helpers'
import { withSection, type DefaultsSection } from '@shared/factory-defaults-helpers'
import { PRESET_LABELS } from '@shared/model-presets'
import { globalCeilings } from '@shared/spend'
import { Button } from '@/components/Button'
import { Field, Select } from '@/components/Fields'
import { LimitInput } from '@/components/LimitInput'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { SettingsBlock } from '@/components/SettingsList'
import { SkillPicker } from '@/features/skills/SkillPicker'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'
import { hasShownDefault, resetShownDefaults } from './newFactoryDefaults'

/**
 * What a new factory starts with. A factory's own tabs can remember the same choices ("Use as default for new factories"). Safety switches
 * (trusting commands, command access, automatic fixes) are not here on purpose: a new factory always starts with them off (ADR-0042).
 */
export function NewFactoriesBlock({ settings }: { settings: Settings }) {
  const defaults: FactoryDefaults = settings.factoryDefaults ?? {}
  const save = (factoryDefaults: FactoryDefaults): void => void saveSettings({ factoryDefaults })
  const remember = (section: DefaultsSection, from: Parameters<typeof withSection>[2]): void => save(withSection(defaults, section, from))
  // A run's limit cannot be looser than the daily limits for all providers (ADR-0058).
  const ceilings = globalCeilings(settings)
  const saved = settings.savedPresets ?? []

  const chooseModels = (choice: string): void => {
    const { modelStrategy: _strategy, modelPreset: _preset, ...kept } = defaults
    // The model only means something for one model on every step; a preset leaves it to its own levels and the providers' tables.
    const { model: _model, ...rest } = kept
    remember('model', choice === '' ? rest : choice === 'single' ? { ...kept, modelStrategy: 'single' } : { ...rest, modelPreset: choice })
  }

  const reset = async (): Promise<void> => {
    const ok = await confirm({
      title: 'Reset what new factories start with?',
      message: 'New factories go back to the built-in starting point. Factories you already made are not changed.',
      confirmLabel: 'Reset',
      danger: true
    })
    if (ok) save(resetShownDefaults(defaults))
  }

  return (
    <SettingsBlock title="New factories" description="What a new factory starts with. Factories you already have do not change.">
      <Field label="Models for the steps">
        {(id) => (
          <Select id={id} value={defaults.modelStrategy === 'single' ? 'single' : (defaults.modelPreset ?? '')} onChange={(e) => chooseModels(e.target.value)}>
            <option value="">Not set (Balanced)</option>
            <option value="single">One model for every step</option>
            {BUILT_IN_PRESETS.map((preset) => (
              <option key={preset} value={preset}>{PRESET_LABELS[preset]}</option>
            ))}
            {saved.length > 0 ? (
              <optgroup label="Your presets">
                {saved.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </optgroup>
            ) : null}
          </Select>
        )}
      </Field>
      <ProviderModelPicker
        inheritLabel="Default provider"
        // A model is named here only for “One model for every step”; a preset takes it from its own levels (Settings → Models).
        hideModel={defaults.modelStrategy !== 'single'}
        value={{ providerId: defaults.providerId, model: defaults.model }}
        onChange={(choice) => remember('model', { ...defaults, providerId: choice.providerId, model: choice.model })}
      />
      <div className="form-row">
        <Field label="Max cost per run (USD)">
          {(id) => (
            <LimitInput id={id} label="Max cost" prefix="$" value={defaults.budget?.maxCostUsd} placeholder="No limit" ceilings={ceilings} onCommit={(maxCostUsd) => remember('budget', { budget: { ...defaults.budget, maxCostUsd } })} />
          )}
        </Field>
        <Field label="Max tokens per run" hint="Input and output together.">
          {(id) => (
            <LimitInput id={id} label="Max tokens" integer value={defaults.budget?.maxTokens} placeholder="No limit" ceilings={ceilings} onCommit={(maxTokens) => remember('budget', { budget: { ...defaults.budget, maxTokens } })} />
          )}
        </Field>
      </div>
      <SkillPicker label="Skills for model steps" value={defaults.skills ?? []} allowUserSkills={settings.userSkillsEnabled} onChange={(skills) => remember('skills', { skills })} />
      <p className="field__hint">Trusting commands, command access and automatic fixes always start off.</p>
      {hasShownDefault(defaults) ? (
        <div className="settings-line">
          <Button variant="danger" onClick={() => void reset()}>Reset to the built-in starting point…</Button>
        </div>
      ) : null}
    </SettingsBlock>
  )
}
