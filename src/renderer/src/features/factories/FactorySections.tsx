import { useCallback, useEffect, useMemo, useState } from 'react'
import { forEachEnabled } from '@shared/for-each'
import { ForEachContext } from './forEachContext'
import type { Factory, Step } from '@shared/domain'
import { applyPresetTiers, presetKindTiers, presetName } from '@shared/model-presets'
import { Button } from '@/components/Button'
import { Field, NumberField, Segmented, Switch } from '@/components/Fields'
import { InfoTip } from '@/components/InfoTip'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { applySetupChange } from '@/lib/factoryFlow'
import { formatBytes, pluralize } from '@/lib/format'
import { countCommandSteps, countDeviceSteps, countLeafSteps, createStep, moveWithin } from '@/lib/steps'
import { ModelStrategyCard } from '@/features/models/ModelStrategyCard'
import { PresetTiersContext } from '@/features/models/PresetTiers'
import { useCatalog } from '@/state/catalog'
import { SkillScopeContext } from '@/features/skills/SkillScope'
import { ProposeSetupDialog } from './ProposeSetupDialog'
import { FlowGraph } from './FlowGraph'
import { SaveAsDefault } from './SaveAsDefault'
import { StepFocusContext, StepList, type StepFocus } from './StepsEditor'
import type { FactoryDraft } from './useFactoryDraft'

/*
 * The parts of a factory shown as tabs. One implementation each.
 */

/** Model strategy: the factory's default provider and model, then how models are chosen per step. */
export function ModelSectionBody({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  if (!factory) return null
  return (
    <>
      <section className="card design__meta" aria-label="Default model">
        <div className="field">
          <span className="field__label">{factory.modelStrategy === 'single' ? 'Default provider and model' : 'Default provider'}</span>
          <ProviderModelPicker
            inheritLabel="App default"
            // One model for every step names it here; a preset leaves the model to the provider's tier table (Settings → Models).
            hideModel={factory.modelStrategy !== 'single'}
            value={{ providerId: factory.providerId, model: factory.model }}
            onChange={(choice) => update((f) => ({ ...f, providerId: choice.providerId, model: choice.model }))}
          />
        </div>
        <div className="card__head card__head--end">
          <SaveAsDefault factory={factory} section="model" />
        </div>
      </section>
      <ModelStrategyCard factory={factory} update={update} />
    </>
  )
}

type View = 'steps' | 'flow'

/** The steps, as a list or a flow, with "Add steps with AI". */
export function StepsSectionBody({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  const [breakdownOpen, setBreakdownOpen] = useState(false)
  const savedPresets = useCatalog((s) => s.settings.data?.savedPresets)
  const appForEach = useCatalog((s) => s.settings.data?.forEach)
  const forEachAvailability = {
    enabled: factory ? forEachEnabled(factory, appForEach ? { forEach: appForEach } : undefined) : false,
    maxItems: appForEach?.maxItems ?? 20,
    maxConcurrency: appForEach?.maxConcurrency ?? 3
  }
  // A new step starts with the tier its factory's preset gives its kind, so it never silently falls back to "Auto".
  const presetSteps = (f: Factory, step: Step): Step[] =>
    f.modelPreset ? applyPresetTiers([step], presetKindTiers(f.modelPreset, savedPresets), presetName(f.modelPreset, savedPresets), { onlyUntiered: true }) : [step]
  const [view, setView] = useState<View>('steps')
  const [focus, setFocus] = useState<StepFocus | null>(null)

  // Clicking a node in the flow: go back to the list and open that step.
  const selectFromFlow = useCallback((id: string) => {
    setView('steps')
    setFocus({ id, nonce: Date.now() })
  }, [])

  const steps = factory?.steps
  const summary = useMemo(() => {
    if (!steps) return ''
    const commands = countCommandSteps(steps)
    const devices = countDeviceSteps(steps)
    return `${pluralize(countLeafSteps(steps), 'model call')}${commands > 0 ? `, ${pluralize(commands, 'command')}` : ''}${devices > 0 ? `, ${pluralize(devices, 'device step')}` : ''} per run.`
  }, [steps])

  if (!factory) return null

  return (
    <>
      <div className="design__steps-head">
        <p className="muted">{summary} Alt+↑/↓ reorders the focused step.</p>
        <div className="design__steps-actions">
          <Segmented<View>
            label="Steps view"
            size="sm"
            value={view}
            options={[
              { value: 'steps', label: 'Steps' },
              { value: 'flow', label: 'Flow' }
            ]}
            onChange={(next) => {
              setFocus(null)
              setView(next)
            }}
          />
          <Button icon="sparkles" onClick={() => setBreakdownOpen(true)}>Add steps with AI</Button>
        </div>
      </div>
      <ForEachContext.Provider value={forEachAvailability}>
      {view === 'flow' ? (
        <FlowGraph
          steps={factory.steps}
          onSelect={selectFromFlow}
          onMove={(parentId, from, to) => update((f) => ({ ...f, steps: moveWithin(f.steps, parentId, from, to) }))}
          onAdd={(kind) => update((f) => ({ ...f, steps: [...f.steps, ...presetSteps(f, createStep(kind))] }))}
        />
      ) : (
        <StepFocusContext.Provider value={focus}>
          <SkillScopeContext.Provider
            value={{ projectPath: factory.context.projectPath, factorySkills: factory.skills ?? [], allowUserSkills: factory.allowUserSkills === true }}
          >
            <PresetTiersContext.Provider value={(step) => presetSteps(factory, step)[0] ?? step}>
              <StepList
                steps={factory.steps}
                rootSteps={factory.steps}
                projectPath={factory.context.projectPath}
                onChange={(next) => update((f) => ({ ...f, steps: next }))}
              />
            </PresetTiersContext.Provider>
          </SkillScopeContext.Provider>
        </StepFocusContext.Provider>
      )}
      </ForEachContext.Provider>
      <ProposeSetupDialog
        open={breakdownOpen}
        factory={factory}
        start="brief"
        onClose={() => setBreakdownOpen(false)}
        onApply={(change) => update((f) => applySetupChange(f, change))}
      />
    </>
  )
}
