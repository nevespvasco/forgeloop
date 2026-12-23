import { useMemo } from 'react'
import type { Gate, Step } from '@shared/domain'
import { Button, IconButton } from '@/components/Button'
import { Field, Switch, TextInput } from '@/components/Fields'
import { MoreOptions } from '@/components/MoreOptions'
import { choiceValue, conditionSources, gateChoiceSources, withoutKey } from '@/lib/steps'
import { ChoiceCards, type Choice } from './ChoiceCards'
import { ConditionFields, DEFAULT_CONDITION } from './ConditionFields'
import type { StepIssues } from './stepIssues'
import { runChanges } from './stepText'

const MODEL_GATES: Choice<Gate>[] = [
  { value: 'none', label: 'Do not stop', description: 'Goes straight on to the next step.' },
  { value: 'before', label: 'Before it runs', description: 'You read the exact request, then approve it or stop the run.' },
  { value: 'after', label: 'After the answer', description: 'You read the answer, and can edit it, before it goes on.' }
]

/** Steps that run something on this machine already ask first, so "do not stop" is worded as what really happens. */
const ASKING_GATES: Choice<Gate>[] = [
  { value: 'none', label: 'Ask, then run', description: 'Asks before it runs, unless this factory trusts commands (its Settings tab).' },
  { value: 'before', label: 'Always ask first', description: 'You see what it will do before it runs, even when the factory trusts commands.' },
  { value: 'after', label: 'Also show the result', description: 'Asks first as well, then stops so you can read the result.' }
]

interface Props {
  step: Step
  rootSteps: readonly Step[]
  issues: StepIssues
  /** `model`: a model step. `asks`: a step that asks before it runs. `none`: a step with no stop of its own (a container, a pull request). */
  stops: 'model' | 'asks' | 'none'
  onChange(step: Step): void
}

/** Whether the run stops at this step for a person, and whether the step runs at all. The same group on every kind of step. */
export function RunSettings({ step, rootSteps, issues, stops, onChange }: Props) {
  const sources = useMemo(() => conditionSources(rootSteps, step.id), [rootSteps, step.id])
  const gateSources = useMemo(() => gateChoiceSources(rootSteps, step.id), [rootSteps, step.id])
  const titleOf = (id: string): string => sources.find((s) => s.id === id)?.label ?? id
  const changed = runChanges(stops === 'none' ? { ...step, gate: 'none' } : step, stops === 'asks', titleOf)
  return (
    <MoreOptions label={stops === 'none' ? 'When it runs' : 'When it runs and stops'} changed={changed} issue={(stops === 'none' ? undefined : issues.gate) ?? issues.condition}>
      {stops === 'none' ? null : <StopFields step={step} asks={stops === 'asks'} sources={sources} gateSources={gateSources} onChange={onChange} />}
      <Switch
        checked={step.when !== undefined}
        onChange={(on) => onChange(on ? { ...step, when: step.when ?? DEFAULT_CONDITION } : withoutKey(step, 'when'))}
        label="Only run when…"
        description="Skips this step unless an earlier answer matches. The steps after it still run."
      />
      {step.when ? <ConditionFields when={step.when} sources={sources} gateSources={gateSources} onChange={(when) => onChange({ ...step, when })} /> : null}
    </MoreOptions>
  )
}

function StopFields({ step, asks, sources, gateSources, onChange }: { step: Step; asks: boolean; sources: ReturnType<typeof conditionSources>; gateSources: ReturnType<typeof gateChoiceSources>; onChange(step: Step): void }) {
  const choices = step.gateChoices
  const add = (labels: readonly string[]): void => {
    const next = [...(choices ?? [])]
    for (const label of labels) next.push({ value: choiceValue(label, next.map((c) => c.value)), label })
    onChange({ ...step, gateChoices: next })
  }
  return (
    <>
      <div className="field">
        <span className="field__label">Stop for you</span>
        <ChoiceCards label="Stop for you" value={step.gate} options={asks ? ASKING_GATES : MODEL_GATES} onChange={(gate) => onChange({ ...step, gate })} />
      </div>
      {step.gate === 'none' ? null : (
        <>
          <Switch
            checked={step.gateWhen !== undefined}
            onChange={(on) => onChange(on ? { ...step, gateWhen: step.gateWhen ?? DEFAULT_CONDITION } : withoutKey(step, 'gateWhen'))}
            label="Stop only when…"
            description={step.gate === 'before' ? 'Stops only if the input matches, for example when a plan mentions a schema change.' : 'Stops only if the answer matches, for example when it mentions a schema change.'}
          />
          {step.gateWhen ? (
            <ConditionFields
              when={step.gateWhen}
              sources={sources.map((s) => (s.id === 'previous' ? { ...s, label: step.gate === 'before' ? 'Input of this step' : 'This step’s answer' } : s))}
              gateSources={gateSources}
              textOnly
              onChange={(gateWhen) => onChange({ ...step, gateWhen })}
            />
          ) : null}
          {asks ? null : (
            <Switch
              checked={choices !== undefined}
              onChange={(on) => (on ? add(['Approve', 'Send back']) : onChange(withoutKey(step, 'gateChoices')))}
              label="Answer with buttons of your own"
              description="Instead of Approve or Stop. A later step or route can read which one you picked. Never answered automatically."
            />
          )}
          {choices && !asks ? (
            <div className="answers">
              {/* An answer keeps the value it was created with, so renaming it never breaks a condition or a route that reads it. */}
              {choices.map((choice, i) => (
                <Field key={choice.value} label={`Answer ${i + 1}`} hint={`Conditions read it as “${choice.value}”.`}>
                  {(id) => (
                    <div className="answers__row">
                      <TextInput id={id} value={choice.label} maxLength={60} onChange={(e) => onChange({ ...step, gateChoices: choices.map((c, j) => (j === i ? { ...c, label: e.target.value } : c)) })} />
                      <IconButton size="sm" icon="trash" label={`Remove answer ${i + 1}`} disabled={choices.length <= 2} onClick={() => onChange({ ...step, gateChoices: choices.filter((_, j) => j !== i) })} />
                    </div>
                  )}
                </Field>
              ))}
              <Button size="sm" icon="plus" disabled={choices.length >= 5} onClick={() => add(['Another answer'])}>Add an answer</Button>
            </div>
          ) : null}
        </>
      )}
    </>
  )
}
