import { useCallback, useMemo, useRef, useState } from 'react'
import { forEachEnabled } from '@shared/for-each'
import { ForEachContext } from './forEachContext'
import type { Factory, Step } from '@shared/domain'
import { applyPresetTiers, presetKindTiers, presetName } from '@shared/model-presets'
import { Button } from '@/components/Button'
import { Card, CardHeader } from '@/components/Card'
import { FieldGroup, Segmented } from '@/components/Fields'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import type { StepEditTarget } from '@shared/api'
import { applySetupChange, applyStepEdit, type StepEdit } from '@/lib/factoryFlow'
import { toast } from '@/state/toasts'
import { pluralize } from '@/lib/format'
import { countCommandSteps, countDeviceSteps, countLeafSteps, createStep, moveWithin } from '@/lib/steps'
import { ModelStrategyCard } from '@/features/models/ModelStrategyCard'
import { PresetTiersContext } from '@/features/models/PresetTiers'
import { useCatalog } from '@/state/catalog'
import { SkillScopeContext } from '@/features/skills/SkillScope'
import { EditStepsDialog } from './EditStepsDialog'
import { ProposeSetupDialog } from './ProposeSetupDialog'
import { StepAiContext } from './stepAi'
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
      <Card className="design__meta" aria-labelledby="default-model-heading">
        <CardHeader
          id="default-model-heading"
          title="Default model"
          topic="the default model"
          tip="The provider and model every step uses unless it picks its own."
          actions={<SaveAsDefault factory={factory} section="model" />}
        />
        <FieldGroup legend={factory.modelStrategy === 'single' ? 'Default provider and model' : 'Default provider'}>
          <ProviderModelPicker
            inheritLabel="App default"
            // One model for every step names it here; a preset leaves the model to the provider's tier table (Settings → Models).
            hideModel={factory.modelStrategy !== 'single'}
            value={{ providerId: factory.providerId, model: factory.model }}
            onChange={(choice) => update((f) => ({ ...f, providerId: choice.providerId, model: choice.model }))}
          />
        </FieldGroup>
      </Card>
      <ModelStrategyCard factory={factory} update={update} />
    </>
  )
}

type View = 'steps' | 'flow'

/** The steps, as a list or a flow, with "Add steps with AI". */
export function StepsSectionBody({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  const [breakdownOpen, setBreakdownOpen] = useState(false)
  /** The "write a step with AI" dialog: open, and where it points. */
  const [editAi, setEditAi] = useState<{ target?: StepEditTarget } | null>(null)
  // Undo runs later: it must see the steps as they are then, and only undo when nothing changed since.
  const latestSteps = useRef<Step[] | undefined>(undefined)
  latestSteps.current = factory?.steps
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

  const applyEdit = (edit: StepEdit): void => {
    const before = factory.steps
    const after = applyStepEdit(factory, edit).steps
    update((f) => ({ ...f, steps: applyStepEdit(f, edit).steps }))
    const title = edit.kind === 'change' ? 'Step changed' : edit.steps.length === 1 ? 'Step added' : `${edit.steps.length} steps added`
    const names = (edit.kind === 'change' ? [edit.step] : edit.steps).map((s) => s.title).join(', ')
    toast.undoable(title, names, () => {
      // Only if nothing was edited since: undoing must not throw away later work.
      if (latestSteps.current && JSON.stringify(latestSteps.current) === JSON.stringify(after)) update((f) => ({ ...f, steps: before }))
      else toast.info('Not undone', 'The steps changed since, so they were left as they are.')
    })
  }

  return (
    <StepAiContext.Provider value={(target) => setEditAi({ target })}>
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
          <Button icon="sparkles" onClick={() => (factory.steps.length > 0 ? setEditAi({}) : setBreakdownOpen(true))}>Add steps with AI</Button>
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
                onAddWithAi={() => setBreakdownOpen(true)}
              />
            </PresetTiersContext.Provider>
          </SkillScopeContext.Provider>
        </StepFocusContext.Provider>
      )}
      </ForEachContext.Provider>
      <EditStepsDialog
        open={editAi !== null}
        factory={factory}
        {...(editAi?.target ? { target: editAi.target } : {})}
        onClose={() => setEditAi(null)}
        onRedraft={() => {
          setEditAi(null)
          setBreakdownOpen(true)
        }}
        onApply={(edit) => applyEdit(edit)}
      />
      <ProposeSetupDialog
        open={breakdownOpen}
        factory={factory}
        start="brief"
        onClose={() => setBreakdownOpen(false)}
        onApply={(change) => update((f) => applySetupChange(f, change))}
      />
    </StepAiContext.Provider>
  )
}
