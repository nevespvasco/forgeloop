import type { Step } from '@shared/domain'
import { DEFAULT_NO_BELOW, DEFAULT_YES_ABOVE } from '@shared/condition-helpers'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { Field, NumberField, Select, Switch, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { MoreOptions } from '@/components/MoreOptions'
import { conditionSources, withoutKey } from '@/lib/steps'
import { useTypesafeStatus } from '@/state/integrations'
import { FOR_EACH_OFF_HINT, useForEach } from '../forEachContext'
import type { BodyProps } from './bodies'
import { JudgedFields } from './JudgedFields'
import { RunSettings } from './RunSettings'

export function LoopBody({ step, rootSteps, issues, onChange, renderNested }: BodyProps) {
  const max = step.maxIterations ?? 3
  const escalates = step.escalateAfter !== undefined && step.escalateAfter < max
  const typesafe = useTypesafeStatus()
  const aiStop = step.stopWhenJudged
  const limits = aiStop && ((aiStop.yesAbove ?? DEFAULT_YES_ABOVE) !== DEFAULT_YES_ABOVE || (aiStop.noBelow ?? DEFAULT_NO_BELOW) !== DEFAULT_NO_BELOW)
  return (
    <>
      <div className="pair">
        <Field label="Rounds at most">
          {(id) => (
            <NumberField
              id={id}
              min={1}
              max={10}
              value={max}
              onCommit={(maxIterations) => {
                // An escalation point at or past the last round would never fire: drop it rather than keep a dead setting.
                const keep = step.escalateAfter !== undefined && step.escalateAfter < maxIterations
                onChange({ ...withoutKey(step, 'escalateAfter'), maxIterations, ...(keep ? { escalateAfter: step.escalateAfter } : {}) })
              }}
            />
          )}
        </Field>
        <Field label="Stop early when an answer contains" hint="Pick a distinctive word. Empty: every round runs.">
          {(id) => <TextInput id={id} value={step.stopWhen ?? ''} placeholder="e.g. LGTM" onChange={(e) => onChange({ ...step, stopWhen: e.target.value || undefined })} />}
        </Field>
      </div>
      <div className="nested">
        <h4 className="nested__title">Repeated in order</h4>
        {renderNested(step.steps ?? [], (steps) => onChange({ ...step, steps }))}
      </div>
      <div className="step-groups">
        <MoreOptions
          label="Stopping and escalating"
          issue={issues.stopRule}
          changed={[aiStop && `Stops when the AI says yes to “${aiStop.question.trim() || '…'}”`, limits && 'Own limits', escalates && `Strongest model from round ${(step.escalateAfter ?? 0) + 1}`]}
        >
          {typesafe.usable || aiStop ? (
            <>
              <Switch
                checked={aiStop !== undefined}
                onChange={(on) => onChange(on ? { ...step, stopWhenJudged: aiStop ?? { question: '' } } : withoutKey(step, 'stopWhenJudged'))}
                label="Let an AI decide when to stop"
                description="After each round TypeSafe answers a yes or no question about the last answer. When it is not sure, you are asked."
              />
              {aiStop ? (
                <JudgedFields
                  label="Stop when the answer is yes to"
                  value={aiStop}
                  about="the last answer of the round"
                  error={issues.stopRule}
                  onChange={(next) => onChange({ ...step, stopWhenJudged: { question: next.question ?? '', yesAbove: next.yesAbove, noBelow: next.noBelow } })}
                />
              ) : null}
            </>
          ) : null}
          <Field label="Switch to the most capable model" hint={max < 2 ? 'Needs at least two rounds.' : 'For when the first rounds do not settle it.'}>
            {(id) => (
              <Select id={id} value={step.escalateAfter === undefined ? '' : String(step.escalateAfter)} disabled={max < 2} onChange={(e) => onChange(e.target.value ? { ...step, escalateAfter: Number(e.target.value) } : withoutKey(step, 'escalateAfter'))}>
                <option value="">Never</option>
                {Array.from({ length: Math.max(0, max - 1) }, (_, i) => i + 1).map((after) => (
                  <option key={after} value={after}>From round {after + 1}</option>
                ))}
              </Select>
            )}
          </Field>
        </MoreOptions>
        <RunSettings step={step} rootSteps={rootSteps} issues={issues} stops="none" onChange={onChange} />
      </div>
    </>
  )
}

export function ParallelBody({ step, rootSteps, issues, onChange, renderNested }: BodyProps) {
  return (
    <>
      <div className="nested">
        <h4 className="nested__title">Run at the same time</h4>
        <p className="nested__note">They cannot read each other’s answers. The step after the group gets all of them together.</p>
        {renderNested(step.steps ?? [], (steps) => onChange({ ...step, steps }))}
      </div>
      <div className="step-groups">
        <RunSettings step={step} rootSteps={rootSteps} issues={issues} stops="none" onChange={onChange} />
      </div>
    </>
  )
}

/** For each item (ADR-0072): where the list comes from, how many copies and how many at once, and what a failed item does. */
export function ForEachBody({ step, rootSteps, issues, onChange, renderNested }: BodyProps) {
  const availability = useForEach()
  const config = { source: 'previous', maxItems: 10, concurrency: 3, onItemFail: 'continue' as const, ...step.forEach }
  const set = (patch: Partial<NonNullable<Step['forEach']>>): void => onChange({ ...step, forEach: { ...config, ...patch } })
  const sources = conditionSources(rootSteps, step.id)
  const gone = !sources.some((s) => s.id === config.source)
  return (
    <>
      {!availability.enabled ? (
        <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="A run stops at this step">
          <p>{FOR_EACH_OFF_HINT}</p>
          {availability.openSettings ? <Button size="sm" onClick={availability.openSettings}>Open its settings</Button> : null}
        </Callout>
      ) : null}
      <Field label="Read the list from" hint="A JSON array, or lines that start with -, * or a number." error={gone ? 'The step this list comes from does not run before this step.' : undefined}>
        {(id) => (
          <Select id={id} value={config.source} onChange={(e) => set({ source: e.target.value })}>
            {gone ? <option value={config.source}>{config.source} (unavailable)</option> : null}
            {sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </Select>
        )}
      </Field>
      <div className="pair">
        <Field label="Items at most">
          {(id) => <NumberField id={id} min={1} max={availability.maxItems} value={Math.min(config.maxItems, availability.maxItems)} onCommit={(maxItems) => set({ maxItems })} />}
        </Field>
        <Field label="At the same time">
          {(id) => <NumberField id={id} min={1} max={availability.maxConcurrency} value={Math.min(config.concurrency, availability.maxConcurrency)} onCommit={(concurrency) => set({ concurrency })} />}
        </Field>
      </div>
      <p className="quiet-line">
        <Icon name="shield" size={14} /> Items are text from a model and are never run as commands. You are asked before the copies start, unless this factory’s permissions say otherwise.
      </p>
      <div className="nested">
        <h4 className="nested__title">Run for each item, in order</h4>
        {renderNested(step.steps ?? [], (steps) => onChange({ ...step, steps }))}
      </div>
      <div className="step-groups">
        <MoreOptions label="If an item fails, and its cost" changed={[config.onItemFail === 'stop' && 'One failure stops the others', config.perItemMaxUsd !== undefined && `Up to $${config.perItemMaxUsd} each`]}>
          <Switch
            checked={config.onItemFail === 'stop'}
            onChange={(on) => set({ onItemFail: on ? 'stop' : 'continue' })}
            label="Stop the others when one fails"
            description="Off: the rest go on, and the step fails only if every item did."
          />
          <Field label="Most one item may cost (USD)" hint="An item that goes over it stops. Empty: only the factory’s budget and the daily limits apply.">
            {(id) => (
              <TextInput
                id={id}
                type="number"
                min={0}
                step={0.01}
                value={config.perItemMaxUsd ?? ''}
                onChange={(e) => {
                  const n = Number(e.target.value)
                  set({ perItemMaxUsd: e.target.value === '' || !Number.isFinite(n) || n <= 0 ? undefined : n })
                }}
              />
            )}
          </Field>
        </MoreOptions>
        <RunSettings step={step} rootSteps={rootSteps} issues={issues} stops="none" onChange={onChange} />
      </div>
    </>
  )
}
