import { useCallback, useMemo, useState } from 'react'
import { Button } from '@/components/Button'
import { Field, Segmented } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { pluralize } from '@/lib/format'
import { countCommandSteps, countDeviceSteps, countLeafSteps } from '@/lib/steps'
import { BreakdownDialog } from './BreakdownDialog'
import { ModelStrategyCard } from '@/features/models/ModelStrategyCard'
import { FactorySettings } from './FactorySettings'
import { FactorySkills } from './FactorySkills'
import { SkillScopeContext } from '@/features/skills/SkillScope'
import { FlowGraph } from './FlowGraph'
import { StepFocusContext, StepList, type StepFocus } from './StepsEditor'
import type { FactoryDraft } from './useFactoryDraft'

type View = 'steps' | 'flow'

export function DesignTab({ draft }: { draft: FactoryDraft }) {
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
    <div className="tab-scroll">
      <div className="design">
        <section className="card design__meta" aria-label="Factory details">
          <Field label="Name">
            {(id) => (
              <input
                id={id}
                className="input"
                value={factory.name}
                onChange={(e) => update((f) => ({ ...f, name: e.target.value }))}
                onBlur={() => {
                  if (factory.name.trim() === '') update((f) => ({ ...f, name: 'Untitled factory' }))
                }}
              />
            )}
          </Field>
          <Field label="Description">
            {(id) => (
              <textarea
                id={id}
                className="input"
                rows={2}
                value={factory.description}
                placeholder="What is this factory for?"
                onChange={(e) => update((f) => ({ ...f, description: e.target.value }))}
              />
            )}
          </Field>
          <Field label="Input hint" hint="Placeholder shown in the task box when running.">
            {(id) => (
              <input
                id={id}
                className="input"
                value={factory.inputHint}
                placeholder="Describe the task…"
                onChange={(e) => update((f) => ({ ...f, inputHint: e.target.value }))}
              />
            )}
          </Field>
          <div className="field">
            <span className="field__label">Default provider and model</span>
            <ProviderModelPicker
              inheritLabel="App default"
              value={{ providerId: factory.providerId, model: factory.model }}
              onChange={(choice) => update((f) => ({ ...f, providerId: choice.providerId, model: choice.model }))}
            />
          </div>
        </section>

        <section aria-labelledby="steps-heading">
          <div className="design__steps-head">
            <div>
              <h2 id="steps-heading" className="design__heading">Steps</h2>
              <p className="muted">{summary} Alt+↑/↓ reorders the focused step.</p>
            </div>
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
        </section>

        <ModelStrategyCard factory={factory} update={update} />
        <FactorySettings draft={draft} />
        <FactorySkills draft={draft} />

      </div>
      <BreakdownDialog
        open={breakdownOpen}
        factory={factory}
        onClose={() => setBreakdownOpen(false)}
        onApply={(next, mode) => update((f) => ({ ...f, steps: mode === 'replace' ? next : [...f.steps, ...next] }))}
      />
    </div>
  )
}
