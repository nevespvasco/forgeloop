import type { FactoryDefaults, WorkspaceConfig } from '@shared/domain'
import { BUILT_IN_PRESETS } from '@shared/domain-helpers'
import { PRESET_LABELS } from '@shared/model-presets'
import { hasAnyDefault, withSection, type DefaultsSection } from '@shared/factory-defaults-helpers'
import { globalCeilings } from '@shared/spend'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Field, NumberField, Select, Switch } from '@/components/Fields'
import { LimitInput } from '@/components/LimitInput'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { SkeletonBlock } from '@/components/Skeleton'
import { PatternList } from '@/features/factories/PatternList'
import { StandardExcludes } from '@/features/factories/StandardExcludes'
import { WorkspaceFields } from '@/features/factories/WorkspaceSection'
import { SkillPicker } from '@/features/skills/SkillPicker'
import { errorMessage } from '@/lib/errors'
import { formatBytes } from '@/lib/format'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'

/**
 * What a new factory starts with. The same choices can be remembered from a factory's own tabs ("Use as default for new
 * factories"); this is where they are all in one place. Safety switches (trusting commands, command access, auto-fix) are
 * not here on purpose: a new factory always starts with them off (ADR-0042).
 */
export function NewFactoriesSection() {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)

  if (state === 'error' && !settings) return <ErrorState title="Could not load settings" message={error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
  if (!settings) return <SkeletonBlock rows={5} label="Loading settings" />

  const defaults: FactoryDefaults = settings.factoryDefaults ?? {}
  const save = async (next: FactoryDefaults): Promise<void> => {
    try {
      await saveSettings({ factoryDefaults: next })
    } catch (e) {
      toast.error('Could not save', errorMessage(e))
    }
  }
  const remember = (section: DefaultsSection, from: Parameters<typeof withSection>[2]): void => void save(withSection(defaults, section, from))

  const workspace: WorkspaceConfig = defaults.workspace ?? { mode: 'folder' }
  // A run budget cannot be looser than the daily limits for all providers (ADR-0058).
  const ceilings = globalCeilings(settings)
  const context = { exclude: defaults.context?.exclude ?? [], maxBytes: defaults.context?.maxBytes ?? 60_000, includeTree: defaults.context?.includeTree ?? true }

  const reset = async (): Promise<void> => {
    const ok = await confirm({
      title: 'Reset what new factories start with?',
      message: 'New factories go back to the built-in starting point. Factories you already made are not changed.',
      confirmLabel: 'Reset',
      danger: true
    })
    if (ok) await save({})
  }

  return (
    <div className="settings-general stack">
      <section className="card" aria-labelledby="newf-intro">
        <h2 id="newf-intro" className="design__heading">New factories</h2>
        <p className="muted">
          What a new factory starts with, so you stop setting the same things every time. A template keeps what it brings (its steps and context);
          these fill in what it leaves open. You can also remember a choice from a factory's own tabs with “Use as default for new factories”.
        </p>
        <p className="muted">Trusting commands, command access and automatic fixes always start off: choose those on each factory.</p>
      </section>

      <section className="card" aria-labelledby="newf-model">
        <h2 id="newf-model" className="design__heading">Provider and model</h2>
        <ProviderModelPicker
          inheritLabel="App default"
          // A model is named here only for “One model for every step”; a preset takes it from its own levels (Settings → Models).
          hideModel={defaults.modelStrategy !== 'single'}
          value={{ providerId: defaults.providerId, model: defaults.model }}
          onChange={(choice) => remember('model', { ...defaults, providerId: choice.providerId, model: choice.model })}
        />
        <Field label="How models are chosen for the steps" hint="A preset gives each kind of step a level and says which provider and model each level uses (Settings → Models), so one preset can mix your providers.">
          {(id) => (
            <Select
              id={id}
              value={defaults.modelStrategy === 'single' ? 'single' : (defaults.modelPreset ?? '')}
              onChange={(e) => {
                const choice = e.target.value
                const { modelStrategy: _strategy, modelPreset: _preset, ...kept } = defaults
                // The model only means something for one model on every step; a preset leaves it to its own levels and the providers' tables.
                const { model: _model, ...rest } = kept
                remember('model', choice === '' ? rest : choice === 'single' ? { ...kept, modelStrategy: 'single' } : { ...rest, modelPreset: choice })
              }}
            >
              <option value="">Not set (Balanced)</option>
              <option value="single">One model for every step</option>
              {BUILT_IN_PRESETS.map((preset) => (
                <option key={preset} value={preset}>{PRESET_LABELS[preset]}</option>
              ))}
              {(settings.savedPresets ?? []).length > 0 ? (
                <optgroup label="Your presets">
                  {(settings.savedPresets ?? []).map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </optgroup>
              ) : null}
            </Select>
          )}
        </Field>
      </section>

      <section className="card" aria-labelledby="newf-workspace">
        <h2 id="newf-workspace" className="design__heading">Where a run works</h2>
        <WorkspaceFields
          value={workspace}
          onChange={(next) => remember('workspace', { workspace: next })}
          factoryName="Your factory"
        />
      </section>

      <section className="card" aria-labelledby="newf-budget">
        <h2 id="newf-budget" className="design__heading">Budget</h2>
        <div className="form-row">
          <Field label="Max cost per run (USD)" hint="Uses provider pricing. Empty means no limit.">
            {(id) => (
              <LimitInput id={id} label="Max cost" prefix="$" value={defaults.budget?.maxCostUsd} placeholder="No limit" ceilings={ceilings} onCommit={(maxCostUsd) => remember('budget', { budget: { ...defaults.budget, maxCostUsd } })} />
            )}
          </Field>
          <Field label="Max tokens per run" hint="Input and output together. Empty means no limit.">
            {(id) => (
              <LimitInput id={id} label="Max tokens" integer value={defaults.budget?.maxTokens} placeholder="No limit" ceilings={ceilings} onCommit={(maxTokens) => remember('budget', { budget: { ...defaults.budget, maxTokens } })} />
            )}
          </Field>
        </div>
      </section>

      <section className="card" aria-labelledby="newf-skills">
        <h2 id="newf-skills" className="design__heading">Skills</h2>
        <SkillPicker
          label="Default skills for model steps"
          value={defaults.skills ?? []}
          allowUserSkills={settings.userSkillsEnabled}
          onChange={(skills) => remember('skills', { skills })}
        />
      </section>

      <section className="card" aria-labelledby="newf-files">
        <h2 id="newf-files" className="design__heading">Files the model sees</h2>
        <PatternList multi label="Exclude" patterns={context.exclude} placeholder="**/*.test.ts, dist" onChange={(exclude) => remember('files', { context: { ...context, exclude } })} />
        <StandardExcludes exclude={context.exclude} onChange={(exclude) => remember('files', { context: { ...context, exclude } })} />
        <Field label="Size limit (bytes)" hint={`Currently ${formatBytes(context.maxBytes)}. Larger limits cost more tokens.`}>
          {(id) => <NumberField id={id} min={1024} max={2_000_000} step={1024} value={context.maxBytes} onCommit={(maxBytes) => remember('files', { context: { ...context, maxBytes } })} />}
        </Field>
        <Switch checked={context.includeTree} onChange={(includeTree) => remember('files', { context: { ...context, includeTree } })} label="Include directory tree" description="Adds a folder overview before the file contents." />
      </section>

      <div className="row">
        <Button variant="danger" disabled={!hasAnyDefault(defaults)} onClick={() => void reset()}>Reset to the built-in starting point</Button>
      </div>
    </div>
  )
}
