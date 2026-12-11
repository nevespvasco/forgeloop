import { DEFAULT_NO_BELOW, DEFAULT_YES_ABOVE, MAX_JUDGED_QUESTION } from '@shared/condition-helpers'
import { Disclosure } from '@/components/Disclosure'
import { Field, NumberField } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { fromPercent, toPercent } from '@/lib/condition'
import { useTypesafeStatus } from '@/state/integrations'

/** A question TypeSafe answers yes or no, with the two limits that turn its probability into yes, no or "ask me" (ADR-0066). */
export interface JudgedValue {
  question?: string
  yesAbove?: number
  noBelow?: number
}

interface Props {
  value: JudgedValue
  onChange(next: JudgedValue): void
  /** What the question is about, for the field's hint. */
  about: string
  error?: string
  /** Distinguishes the fields of two editors on one screen. */
  label?: string
}

/** The question and limits of a judged condition, shared by a step's "Only when…" and a loop's stop rule. */
export function JudgedFields({ value, onChange, about, error, label = 'Question for the AI' }: Props) {
  const { status, usable } = useTypesafeStatus()
  const yes = value.yesAbove ?? DEFAULT_YES_ABOVE
  const no = value.noBelow ?? DEFAULT_NO_BELOW
  return (
    <>
      <Field label={label} error={error} hint={`A question with a yes or no answer about ${about}. Example: “Did the review find a problem that must be fixed?”`}>
        {(id) => (
          <input
            id={id}
            className="input"
            value={value.question ?? ''}
            maxLength={MAX_JUDGED_QUESTION}
            placeholder="Did the review find a problem that must be fixed?"
            onChange={(e) => onChange({ ...value, question: e.target.value })}
          />
        )}
      </Field>
      <Disclosure label={`Limits: at ${toPercent(yes)}% or more it counts as yes, at ${toPercent(no)}% or less as no`} className="judged-limits">
        <p className="judged-limits__row">
          <span>Yes from</span>
          <NumberField aria-label="Yes from (percent)" min={0} max={100} value={toPercent(yes)} onCommit={(n) => onChange({ ...value, yesAbove: fromPercent(n) })} />
          <span>% · no up to</span>
          <NumberField aria-label="No up to (percent)" min={0} max={100} value={toPercent(no)} onCommit={(n) => onChange({ ...value, noBelow: fromPercent(n) })} />
          <span>%</span>
        </p>
        <p className="field__hint">In between, or when the AI cannot answer, you are asked. With nobody to ask, a step is skipped and a loop goes on.</p>
      </Disclosure>
      {usable ? null : (
        <div className="callout callout--warning" role="note">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            {status?.enabled ? 'TypeSafe has no API key yet.' : 'TypeSafe is switched off.'} Until you set it up in Settings → Integrations, you will be asked each time instead.
          </div>
        </div>
      )}
    </>
  )
}
