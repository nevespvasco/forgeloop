import type { Step } from '@shared/domain'
import { Field, NumberField, Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { InfoTip } from '@/components/InfoTip'
import { conditionSources, withoutKey } from '@/lib/steps'
import { FOR_EACH_OFF_HINT, useForEach } from '../forEachContext'
import { useTypesafeStatus } from '@/state/integrations'
import type { BodyProps } from './bodies'
import { ChoiceCards } from './ChoiceCards'
import { RunsRow } from './commonRows'
import { JudgedFields } from './JudgedFields'
import { SettingRow, SettingsGroup } from './SettingRow'

export function LoopBody({ step, rootSteps, issues, onChange, renderNested }: BodyProps) {
  const max = step.maxIterations ?? 3
  const escalates = step.escalateAfter !== undefined && step.escalateAfter < max
  const typesafe = useTypesafeStatus()
  const aiStop = step.stopWhenJudged
  const aiStopError = issues.stopRule
  return (
    <>
      <p className="sentence-line">
        <span>Repeat up to</span>
        <NumberField
          aria-label="Maximum passes"
          min={1}
          max={10}
          value={max}
          onCommit={(maxIterations) => {
            // An escalation point at or past the last pass would never fire: drop it rather than keep a dead setting.
            const keep = step.escalateAfter !== undefined && step.escalateAfter < maxIterations
            onChange({ ...withoutKey(step, 'escalateAfter'), maxIterations, ...(keep ? { escalateAfter: step.escalateAfter } : {}) })
          }}
        />
        <span>times, and stop early when the output contains</span>
        <input
          className="input sentence-line__text"
          aria-label="Stop when the output contains"
          value={step.stopWhen ?? ''}
          placeholder="e.g. LGTM"
          onChange={(e) => onChange({ ...step, stopWhen: e.target.value || undefined })}
        />
        <InfoTip topic="stopping a loop" text="Checked after each pass, in the output of any step in the loop, ignoring upper and lower case. Pick a distinctive word. Leave it empty to always run every pass." />
      </p>
      <div className="nested">
        <h4 className="nested__title">Inside the loop, in order</h4>
        {renderNested(step.steps ?? [], (steps) => onChange({ ...step, steps }))}
      </div>
      <SettingsGroup>
        {typesafe.usable || aiStop ? (
          <SettingRow icon="diamond" label="AI stop rule" value={aiStop ? `Stops when the AI says yes to “${aiStop.question.trim() || '…'}”` : 'Off'} issue={aiStopError}>
            <ChoiceCards
              label="Stop early when an AI says so"
              value={aiStop ? 'on' : 'off'}
              options={[
                { value: 'off', label: 'Only the text above', description: 'The loop stops when the text appears, or after the last pass.' },
                { value: 'on', label: 'Ask the AI after each pass', description: 'After each pass TypeSafe answers a yes or no question about the last output. When it is not sure, you are asked.' }
              ]}
              onChange={(v) => onChange(v === 'on' ? { ...step, stopWhenJudged: aiStop ?? { question: '' } } : withoutKey(step, 'stopWhenJudged'))}
            />
            {aiStop ? (
              <JudgedFields
                label="Stop when the answer is yes to"
                value={aiStop}
                about="the last output of the pass"
                error={aiStopError}
                onChange={(next) => onChange({ ...step, stopWhenJudged: { question: next.question ?? '', yesAbove: next.yesAbove, noBelow: next.noBelow } })}
              />
            ) : null}
          </SettingRow>
        ) : null}
        <SettingRow icon="arrowUp" label="Escalation" value={escalates ? `From pass ${(step.escalateAfter ?? 0) + 1}, the most capable model` : 'Never'}>
          <Field label="Switch to the most capable model" hint="When the first passes do not settle it, the remaining ones use the Most capable tier (Settings → Models, or this factory's model per tier).">
            {(id) => (
              <Select
                id={id}
                value={step.escalateAfter === undefined ? '' : String(step.escalateAfter)}
                disabled={max < 2}
                onChange={(e) => onChange(e.target.value ? { ...step, escalateAfter: Number(e.target.value) } : withoutKey(step, 'escalateAfter'))}
              >
                <option value="">Never</option>
                {Array.from({ length: Math.max(0, max - 1) }, (_, i) => i + 1).map((after) => (
                  <option key={after} value={after}>From pass {after + 1}</option>
                ))}
              </Select>
            )}
          </Field>
        </SettingRow>
        <RunsRow step={step} rootSteps={rootSteps} issue={issues.condition} onChange={onChange} />
      </SettingsGroup>
    </>
  )
}

export function ParallelBody({ step, rootSteps, issues, onChange, renderNested }: BodyProps) {
  return (
    <>
      <div className="nested">
        <h4 className="nested__title">Run at the same time</h4>
        <p className="nested__note">
          They start together and cannot read each other&apos;s output.{' '}
          <InfoTip topic="parallel groups" text="The group finishes when all of them have, and passes their combined output on as the previous output." />
        </p>
        {renderNested(step.steps ?? [], (steps) => onChange({ ...step, steps }))}
      </div>
      <SettingsGroup>
        <RunsRow step={step} rootSteps={rootSteps} issue={issues.condition} onChange={onChange} />
      </SettingsGroup>
    </>
  )
}

/** For each item (ADR-0072): where the list comes from, how many copies and how many at once, and what a failed item does. */
export function ForEachBody({ step, rootSteps, issues, onChange, renderNested }: BodyProps) {
  const availability = useForEach()
  const config = { source: 'previous', maxItems: 10, concurrency: 3, onItemFail: 'continue' as const, ...step.forEach }
  const set = (patch: Partial<NonNullable<Step['forEach']>>): void => onChange({ ...step, forEach: { ...config, ...patch } })
  const sources = conditionSources(rootSteps, step.id)
  return (
    <>
      {!availability.enabled ? (
        <div className="callout callout--warning" role="note">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            <div className="callout__title">This step will not run</div>
            {FOR_EACH_OFF_HINT} A run stops here with a message until then.
          </div>
        </div>
      ) : null}
      <p className="sentence-line">
        <span>Read the list from</span>
        <Select aria-label="Where the list comes from" value={config.source} onChange={(e) => set({ source: e.target.value })}>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>{s.label}</option>
          ))}
        </Select>
        <span>and run the steps below for up to</span>
        <NumberField aria-label="Most items" min={1} max={availability.maxItems} value={Math.min(config.maxItems, availability.maxItems)} onCommit={(maxItems) => set({ maxItems })} />
        <span>items,</span>
        <NumberField aria-label="Copies at the same time" min={1} max={availability.maxConcurrency} value={Math.min(config.concurrency, availability.maxConcurrency)} onCommit={(concurrency) => set({ concurrency })} />
        <span>at a time.</span>
        <InfoTip
          topic="lists"
          text="The list can be a JSON array, or lines that start with -, * or a number. Each item is passed as {{each}}, with {{each.index}} and {{each.total}}. Items are text from a model: they are never run as commands. You are asked before the copies start, unless this factory's autonomy says otherwise."
        />
      </p>
      <div className="nested">
        <h4 className="nested__title">For each item, in order</h4>
        {renderNested(step.steps ?? [], (steps) => onChange({ ...step, steps }))}
      </div>
      <SettingsGroup>
        <SettingRow icon="alert" label="When an item fails" value={config.onItemFail === 'stop' ? 'Stop the others' : 'Go on with the others'}>
          <ChoiceCards
            label="When an item fails"
            value={config.onItemFail}
            options={[
              { value: 'continue', label: 'Go on with the others', description: 'The failed item is marked; the step only fails when every item failed.' },
              { value: 'stop', label: 'Stop the others', description: 'The first failure stops the copies still running and the step fails.' }
            ]}
            onChange={(onItemFail) => set({ onItemFail })}
          />
        </SettingRow>
        <SettingRow icon="zap" label="Cost per item" value={config.perItemMaxUsd !== undefined ? `Up to $${config.perItemMaxUsd} each` : 'No limit of its own'}>
          <Field label="Most one item may cost (USD)" hint="Empty: only the factory budget and the daily limits apply. An item that goes over stops; the others go on unless failures stop them.">
            {(id) => (
              <input
                id={id}
                className="input"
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
        </SettingRow>
        <RunsRow step={step} rootSteps={rootSteps} issue={issues.condition} onChange={onChange} />
      </SettingsGroup>
    </>
  )
}
