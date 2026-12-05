import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Factory } from '@shared/domain'
import { Button } from '@/components/Button'
import { Field, NumberField, Segmented, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { InfoTip } from '@/components/InfoTip'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { formatBytes, pluralize } from '@/lib/format'
import { countCommandSteps, countDeviceSteps, countLeafSteps } from '@/lib/steps'
import { ModelStrategyCard } from '@/features/models/ModelStrategyCard'
import { SkillScopeContext } from '@/features/skills/SkillScope'
import { BreakdownDialog } from './BreakdownDialog'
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
          <span className="field__label">Default provider and model</span>
          <ProviderModelPicker
            inheritLabel="App default"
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

/** The steps, as a list or a flow, with "Break down a goal with AI". */
export function StepsSectionBody({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  const [breakdownOpen, setBreakdownOpen] = useState(false)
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
          <Button icon="sparkles" onClick={() => setBreakdownOpen(true)}>Break down a goal with AI</Button>
        </div>
      </div>
      {view === 'flow' ? (
        factory.steps.length === 0 ? (
          <p className="step-list__empty"><Icon name="flow" size={14} /> No steps yet. Switch to Steps and add one to see the flow.</p>
        ) : (
          <FlowGraph steps={factory.steps} onSelect={selectFromFlow} />
        )
      ) : (
        <StepFocusContext.Provider value={focus}>
          <SkillScopeContext.Provider
            value={{ projectPath: factory.context.projectPath, factorySkills: factory.skills ?? [], allowUserSkills: factory.allowUserSkills === true }}
          >
            <StepList
              steps={factory.steps}
              rootSteps={factory.steps}
              projectPath={factory.context.projectPath}
              onChange={(next) => update((f) => ({ ...f, steps: next }))}
            />
          </SkillScopeContext.Provider>
        </StepFocusContext.Provider>
      )}
      <BreakdownDialog
        open={breakdownOpen}
        factory={factory}
        onClose={() => setBreakdownOpen(false)}
        onApply={(next, mode) => update((f) => ({ ...f, steps: mode === 'replace' ? next : [...f.steps, ...next] }))}
      />
    </>
  )
}
