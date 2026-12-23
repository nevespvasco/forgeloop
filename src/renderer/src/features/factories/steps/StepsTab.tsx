import { useCallback, useMemo, useRef, useState } from 'react'
import type { Factory, Step } from '@shared/domain'
import type { StepEditTarget } from '@shared/api'
import { forEachEnabled } from '@shared/for-each'
import { applyPresetTiers, presetKindTiers, presetName } from '@shared/model-presets'
import { Button } from '@/components/Button'
import { Segmented } from '@/components/Fields'
import { MoreOptions } from '@/components/MoreOptions'
import { PresetTiersContext } from '@/features/models/PresetTiers'
import { SkillScopeContext } from '@/features/skills/SkillScope'
import { applySetupChange, applyStepEdit, type StepEdit } from '@/lib/factoryFlow'
import { navigate } from '@/lib/router'
import { createStep, moveWithin } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { EditStepsDialog } from '../EditStepsDialog'
import { ForEachContext } from '../forEachContext'
import { ProposeSetupDialog } from '../ProposeSetupDialog'
import { StepAiContext } from '../stepAi'
import type { FactoryDraft } from '../useFactoryDraft'
import { FlowView } from '../flow/FlowView'
import { useStepPlan } from '../model/useStepPlan'
import { StepFocusContext, StepList, type StepFocus } from './StepList'
import { RolesContext } from './rolesContext'
import { RolesPanel } from './RolesPanel'
import { ScorersPanel, scoresIssue } from './ScorersPanel'
import { StepsEnvContext, type StepsEnv } from './stepsEnv'
import { TemplateUpdateNotice } from './TemplateUpdateNotice'

type View = 'list' | 'diagram'

interface Props {
  draft: FactoryDraft
  /** The draft is a template's: what a template never keeps (scores, the models a run would use, where a factory's settings are) is left out. */
  template?: boolean
}

/** The steps from top to bottom, one "Add step", and AI help. The diagram is another way to look at the same list, never the only way to do something. */
export function StepsSectionBody({ draft, template = false }: Props) {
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
    maxConcurrency: appForEach?.maxConcurrency ?? 3,
    ...(factory && !template ? { openSettings: () => navigate({ page: 'factory', id: factory.id, tab: 'settings', part: 'limits' }) } : {})
  }
  // A new step starts with the level its factory's preset gives its kind, so it never silently falls back to following the factory.
  const presetSteps = (f: Factory, step: Step): Step[] =>
    f.modelPreset ? applyPresetTiers([step], presetKindTiers(f.modelPreset, savedPresets), presetName(f.modelPreset, savedPresets), { onlyUntiered: true }) : [step]
  const [view, setView] = useState<View>('list')
  const [focus, setFocus] = useState<StepFocus | null>(null)

  // Clicking a node in the flow: go back to the list and open that step.
  const selectFromFlow = useCallback((id: string) => {
    setView('list')
    setFocus({ id, nonce: Date.now() })
  }, [])

  const plan = useStepPlan(template ? null : factory)
  const trusted = factory?.trustCommands === true
  const singleModel = factory?.modelStrategy === 'single'
  const env = useMemo<StepsEnv>(() => ({ trusted, singleModel, models: new Map(plan.map((row) => [row.id, row.label])) }), [trusted, singleModel, plan])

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
      <TemplateUpdateNotice draft={draft} />
      {factory.steps.length > 1 ? (
        <div className="steps-head">
          <p className="muted">Steps run from top to bottom.</p>
          <Segmented<View>
            label="View"
            size="sm"
            value={view}
            options={[
              { value: 'list', label: 'List' },
              { value: 'diagram', label: 'Diagram' }
            ]}
            onChange={(next) => {
              setFocus(null)
              setView(next)
            }}
          />
        </div>
      ) : null}
      <ForEachContext.Provider value={forEachAvailability}>
        {view === 'diagram' && factory.steps.length > 1 ? (
          <FlowView
            steps={factory.steps}
            onSelect={selectFromFlow}
            onMove={(parentId, from, to) => update((f) => ({ ...f, steps: moveWithin(f.steps, parentId, from, to) }))}
            onAdd={(kind) => update((f) => ({ ...f, steps: [...f.steps, ...presetSteps(f, createStep(kind))] }))}
          />
        ) : (
          <StepsEnvContext.Provider value={env}>
            <StepFocusContext.Provider value={focus}>
              <SkillScopeContext.Provider
                value={{ projectPath: factory.context.projectPath, factorySkills: factory.skills ?? [], allowUserSkills: factory.allowUserSkills === true }}
              >
                <PresetTiersContext.Provider value={(step) => presetSteps(factory, step)[0] ?? step}>
                  <RolesContext.Provider value={factory.roles ?? []}>
                    <StepList
                      steps={factory.steps}
                      rootSteps={factory.steps}
                      projectPath={factory.context.projectPath}
                      onChange={(next) => update((f) => ({ ...f, steps: next }))}
                      footer={
                        <Button icon="sparkles" variant="ghost" onClick={() => (factory.steps.length > 0 ? setEditAi({}) : setBreakdownOpen(true))}>
                          Add steps with AI
                        </Button>
                      }
                    />
                  </RolesContext.Provider>
                </PresetTiersContext.Provider>
              </SkillScopeContext.Provider>
            </StepFocusContext.Provider>
          </StepsEnvContext.Provider>
        )}
      </ForEachContext.Provider>
      <div className="step-groups">
        <MoreOptions label="Shared roles" changed={(factory.roles ?? []).map((r) => r.title || 'Unnamed')}>
          <RolesPanel
            roles={factory.roles ?? []}
            steps={factory.steps}
            onChange={(roles, steps) => update((f) => ({ ...f, roles, ...(steps ? { steps } : {}) }))}
          />
        </MoreOptions>
        {template ? null : (
          <MoreOptions label="Scores" changed={(factory.scorers ?? []).map((s) => `${s.name || 'Unnamed'}: ${s.sampling > 0 ? `${s.sampling}% of runs` : 'off'}`)} issue={scoresIssue(factory.scorers ?? [])}>
            <ScorersPanel scorers={factory.scorers ?? []} steps={factory.steps} onChange={(scorers) => update((f) => ({ ...f, scorers }))} />
          </MoreOptions>
        )}
      </div>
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
