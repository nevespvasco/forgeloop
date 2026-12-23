import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Factory, Step } from '@shared/domain'
import type { StepEditTarget } from '@shared/api'
import { forEachEnabled } from '@shared/for-each'
import { applyPresetTiers, presetKindTiers, presetName } from '@shared/model-presets'
import { Button } from '@/components/Button'
import { Segmented } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Row, Rows } from '@/components/Rows'
import { SplitView } from '@/components/SplitView'
import { PresetTiersContext } from '@/features/models/PresetTiers'
import { SkillScopeContext } from '@/features/skills/SkillScope'
import { applySetupChange, applyStepEdit, type StepEdit } from '@/lib/factoryFlow'
import { navigate } from '@/lib/router'
import { createStep, moveItem, moveWithin } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { EditStepsDialog } from '../EditStepsDialog'
import { ForEachContext } from '../forEachContext'
import { ProposeSetupDialog } from '../ProposeSetupDialog'
import { StepAiContext } from '../stepAi'
import type { FactoryDraft } from '../useFactoryDraft'
import { FlowView } from '../flow/FlowView'
import { useStepPlan } from '../model/useStepPlan'
import { StepSelectionContext, type StepSelection } from './selection'
import { StepEditor } from './StepEditor'
import { StepList } from './StepList'
import { nestedIn, placeOf, withSiblings } from './stepTree'
import { RolesContext } from './rolesContext'
import { RolesPanel } from './RolesPanel'
import { ScorersPanel, scoresIssue } from './ScorersPanel'
import { StepsEnvContext, type StepsEnv } from './stepsEnv'
import { TemplateUpdateNotice } from './TemplateUpdateNotice'

type View = 'list' | 'diagram'

/** What the pane can show besides a step: things set once for the whole factory. No step id starts with "#". */
const ROLES = '#roles'
const SCORES = '#scores'

function SharedPane({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="step-pane">
      <div className="pane__head"><h2 className="pane__title">{title}</h2></div>
      <div className="pane__scroll"><div className="pane__body step-pane__body">{children}</div></div>
    </div>
  )
}

interface Props {
  draft: FactoryDraft
  /** The draft is a template's: what a template never keeps (scores, the models a run would use, where a factory's settings are) is left out. */
  template?: boolean
}

/**
 * The steps from top to bottom with one "Add step" and AI help, and beside them the editor of the one that is picked. The diagram is
 * another way to look at the same list, never the only way to do something.
 */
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
  // Undefined until something is picked: then the first step, which only shows where both panes fit. Null after going back to the list.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined)
  // Editors already opened stay in the page while they are hidden, so nothing typed in them is lost by looking at another step.
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set())
  const root = useRef<HTMLDivElement>(null)
  const lastShown = useRef<string | undefined>(undefined)
  const known = (id: string): boolean => id === ROLES || (id === SCORES && !template) || (factory !== null && placeOf(factory.steps, id) !== undefined)
  const current = chosen === null ? undefined : chosen !== undefined && known(chosen) ? chosen : factory?.steps[0]?.id
  const [titleWanted, setTitleWanted] = useState(0)
  const selection = useMemo<StepSelection>(
    () => ({
      selected: current,
      select: (id, focusTitle) => {
        setVisited((v) => new Set([...v, ...(current ? [current] : []), ...(id ? [id] : [])]))
        setChosen(id)
        if (focusTitle) setTitleWanted((n) => n + 1)
      }
    }),
    [current]
  )
  const { select } = selection

  // A step that was just made is named first. The menu that made it gives the focus back to its button as it closes, so this waits its turn.
  useEffect(() => {
    if (titleWanted === 0) return
    const timer = window.setTimeout(() => root.current?.querySelector<HTMLInputElement>('.step-pane:not([hidden]) [data-step-title]')?.focus(), 80)
    return () => window.clearTimeout(timer)
  }, [titleWanted])

  // Where one pane shows at a time, what was pressed is gone from the screen: the focus goes to the pane, or back to the row.
  useEffect(() => {
    const from = lastShown.current
    lastShown.current = current ?? from
    if (chosen === undefined) return
    const timer = window.setTimeout(() => {
      const active = document.activeElement
      if (active instanceof HTMLElement && active !== document.body && active.offsetParent !== null) return
      const row = [...(root.current?.querySelectorAll<HTMLElement>('[data-step-id]') ?? [])].find((el) => el.dataset.stepId === from)
      const target = chosen === null ? row?.querySelector<HTMLElement>('.row__main') : root.current?.querySelector<HTMLElement>('.split__back button')
      target?.focus()
    }, 80)
    return () => window.clearTimeout(timer)
  }, [chosen, current])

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

  const roles = factory.roles ?? []
  const scorers = factory.scorers ?? []
  const scoreProblem = scoresIssue(scorers)
  const shown = [...new Set([...visited, ...(current ? [current] : [])])].flatMap((id) => placeOf(factory.steps, id) ?? [])
  const detail = current ? (
    <>
      {shown.map(({ step, parent }) => (
        <StepEditor
          key={step.id}
          step={step}
          rootSteps={factory.steps}
          projectPath={factory.context.projectPath}
          nested={nestedIn(parent?.kind)}
          hidden={step.id !== current}
          onChange={(next) => update((f) => ({ ...f, steps: withSiblings(f.steps, step.id, (list) => list.map((s) => (s.id === step.id ? next : s))) }))}
          onMove={(by) => update((f) => ({ ...f, steps: withSiblings(f.steps, step.id, (list) => { const from = list.findIndex((s) => s.id === step.id); return moveItem(list, from, from + by) }) }))}
        />
      ))}
      {current === ROLES ? (
        <SharedPane title="Shared roles">
          <RolesPanel roles={roles} steps={factory.steps} onChange={(next, steps) => update((f) => ({ ...f, roles: next, ...(steps ? { steps } : {}) }))} />
        </SharedPane>
      ) : null}
      {current === SCORES ? (
        <SharedPane title="Scores">
          <ScorersPanel scorers={scorers} steps={factory.steps} onChange={(next) => update((f) => ({ ...f, scorers: next }))} />
        </SharedPane>
      ) : null}
    </>
  ) : null

  return (
    <StepAiContext.Provider value={(target) => setEditAi({ target })}>
      <ForEachContext.Provider value={forEachAvailability}>
        <StepsEnvContext.Provider value={env}>
          <StepSelectionContext.Provider value={selection}>
            <SkillScopeContext.Provider value={{ projectPath: factory.context.projectPath, factorySkills: factory.skills ?? [], allowUserSkills: factory.allowUserSkills === true }}>
              <PresetTiersContext.Provider value={(step) => presetSteps(factory, step)[0] ?? step}>
                <RolesContext.Provider value={roles}>
                  <div ref={root} className={`steps${chosen === undefined ? ' steps--untouched' : ''}`}>
                    <TemplateUpdateNotice draft={draft} />
                    <SplitView name="steps" initial={58} detailLabel="Step settings" onBack={chosen === undefined ? undefined : () => setChosen(null)} detail={detail}>
                      {factory.steps.length > 1 ? (
                        <div className="steps-bar">
                          <Segmented<View>
                            label="View"
                            size="sm"
                            value={view}
                            options={[
                              { value: 'list', label: 'List' },
                              { value: 'diagram', label: 'Diagram' }
                            ]}
                            onChange={setView}
                          />
                        </div>
                      ) : null}
                      {view === 'diagram' && factory.steps.length > 1 ? (
                        <FlowView
                          steps={factory.steps}
                          selected={current}
                          onSelect={select}
                          onMove={(parentId, from, to) => update((f) => ({ ...f, steps: moveWithin(f.steps, parentId, from, to) }))}
                          onAdd={(kind) => {
                            const added = presetSteps(factory, createStep(kind))
                            update((f) => ({ ...f, steps: [...f.steps, ...added] }))
                            select(added[0]?.id, true)
                          }}
                        />
                      ) : (
                        <div className="pane__scroll">
                          <StepList
                            steps={factory.steps}
                            rootSteps={factory.steps}
                            projectPath={factory.context.projectPath}
                            onChange={(next) => update((f) => ({ ...f, steps: next }))}
                            footer={
                              <Button icon="sparkles" size="sm" variant="ghost" onClick={() => (factory.steps.length > 0 ? setEditAi({}) : setBreakdownOpen(true))}>
                                Add steps with AI
                              </Button>
                            }
                          />
                        </div>
                      )}
                      <Rows label="Set once for the whole factory" className="steps-shared">
                        <Row title="Shared roles" sub={roles.map((r) => r.title || 'Unnamed').join(' · ') || 'None'} selected={current === ROLES} onSelect={() => select(ROLES)} icon={<Icon name="bookmark" size={15} />} />
                        {template ? null : (
                          <Row
                            title="Scores"
                            sub={scorers.map((s) => `${s.name || 'Unnamed'}: ${s.sampling > 0 ? `${s.sampling}% of runs` : 'off'}`).join(' · ') || 'None'}
                            end={scoreProblem ? <span className="step-flags"><span className="step-flags__issue"><Icon name="alert" size={12} /> {scoreProblem}</span></span> : null}
                            selected={current === SCORES}
                            onSelect={() => select(SCORES)}
                            icon={<Icon name="barChart" size={15} />}
                          />
                        )}
                      </Rows>
                    </SplitView>
                  </div>
                </RolesContext.Provider>
              </PresetTiersContext.Provider>
            </SkillScopeContext.Provider>
          </StepSelectionContext.Provider>
        </StepsEnvContext.Provider>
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
