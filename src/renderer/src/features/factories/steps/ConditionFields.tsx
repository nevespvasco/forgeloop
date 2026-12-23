import type { Condition } from '@shared/domain'
import { Field, Select, TextInput } from '@/components/Fields'
import { CONDITION_OPS, TEXT_CONDITION_OPS, validateCondition } from '@/lib/condition'
import { useTypesafeStatus } from '@/state/integrations'
import { JudgedFields } from './JudgedFields'

export const DEFAULT_CONDITION: Condition = { source: 'previous', op: 'contains', value: '' }

interface Props {
  when: Condition
  sources: readonly { id: string; label: string }[]
  /** Earlier gates where a person chooses (ADR-0145): their choice can be read too. */
  gateSources?: readonly { id: string; label: string; values: string[] }[]
  /** No AI judgement (a gate's own condition). */
  textOnly?: boolean
  onChange(next: Condition): void
}

/** The fields of one condition: which output, which test, and the text or the AI question. Shared by "Only run when…", a stop and a route. */
export function ConditionFields({ when, sources, gateSources = [], textOnly = false, onChange }: Props) {
  const typesafe = useTypesafeStatus()
  const ofGate = when.of === 'gate'
  // "Judged by AI" is offered once TypeSafe is usable, and stays visible on a condition that already uses it (an imported factory).
  // A person's choice is a fixed word: it is compared as text, never judged.
  const ops = !textOnly && !ofGate && (typesafe.usable || when.op === 'judged') ? CONDITION_OPS : TEXT_CONDITION_OPS
  const judged = when.op === 'judged' && !ofGate
  const valueError = validateCondition(when)
  const lookAt = ofGate ? `gate:${when.source}` : when.source
  const sourceMissing = ofGate ? !gateSources.some((s) => s.id === when.source) : !sources.some((s) => s.id === when.source)
  const gateValues = ofGate ? gateSources.find((s) => s.id === when.source)?.values : undefined
  const pick = (value: string): void => {
    if (value.startsWith('gate:')) {
      const source = value.slice('gate:'.length)
      const first = gateSources.find((s) => s.id === source)?.values[0] ?? ''
      onChange({ source, of: 'gate', op: when.op === 'judged' ? 'contains' : when.op, value: first })
    } else {
      const { of: _of, ...rest } = when
      onChange({ ...rest, source: value })
    }
  }
  return (
    <>
      <div className="sentence">
        <Field label="Look at" error={sourceMissing ? 'The step this condition reads does not run before this step.' : undefined}>
          {(id) => (
            <Select id={id} value={lookAt} onChange={(e) => pick(e.target.value)}>
              {sourceMissing ? <option value={lookAt}>{when.source} (unavailable)</option> : null}
              {sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              {gateSources.map((s) => <option key={`gate:${s.id}`} value={`gate:${s.id}`}>{s.label}</option>)}
            </Select>
          )}
        </Field>
        <Field label="Which">
          {(id) => (
            <Select id={id} value={when.op} onChange={(e) => onChange({ ...when, op: e.target.value as Condition['op'] })}>
              {ops.map((o) => <option key={o.value} value={o.value}>{o.value === 'matches' ? 'matches a pattern (regex)' : o.label}</option>)}
            </Select>
          )}
        </Field>
        {gateValues && when.op !== 'matches' ? (
          <Field label="Choice">
            {(id) => (
              <Select id={id} value={when.value} onChange={(e) => onChange({ ...when, value: e.target.value })}>
                {gateValues.includes(when.value) ? null : <option value={when.value}>{when.value || '(choose)'}</option>}
                {gateValues.map((v) => <option key={v} value={v}>{v}</option>)}
              </Select>
            )}
          </Field>
        ) : judged ? null : (
          <Field label={when.op === 'matches' ? 'Pattern' : 'Text'} error={valueError} hint="Upper and lower case count as the same.">
            {(id) => (
              <TextInput
                id={id}
                mono={when.op === 'matches'}
                value={when.value}
                spellCheck={false}
                placeholder={when.op === 'matches' ? 'LGTM|approved' : 'e.g. LGTM'}
                onChange={(e) => onChange({ ...when, value: e.target.value })}
              />
            )}
          </Field>
        )}
      </div>
      {judged ? (
        <JudgedFields
          value={when}
          about="the output chosen above"
          error={valueError}
          onChange={(next) => onChange({ ...when, question: next.question, yesAbove: next.yesAbove, noBelow: next.noBelow })}
        />
      ) : null}
    </>
  )
}
