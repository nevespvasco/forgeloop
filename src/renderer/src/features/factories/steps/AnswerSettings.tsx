import type { Step } from '@shared/domain'
import { Field, Select, Switch } from '@/components/Fields'
import { MoreOptions } from '@/components/MoreOptions'
import { withoutKey } from '@/lib/steps'
import { answerChanges } from './stepText'

interface Props {
  step: Step
  onChange(step: Step): void
}

/** Keeps what the step answered as a note later runs can read. */
export function RememberSwitch({ step, onChange }: Props) {
  return (
    <Switch
      checked={step.remember}
      onChange={(remember) => onChange({ ...step, remember })}
      label={step.kind === 'command' || step.kind === 'device' ? 'Save its output to memory' : 'Save its answer to memory'}
      description="After each run, up to 2,000 characters are kept as a note of this factory."
    />
  )
}

/** What a model step may ask (ADR-0061), what it reports (ADR-0084) and what is kept of it. */
export function AnswerSettings({ step, onChange }: Props) {
  return (
    <MoreOptions label="Questions, follow-ups and memory" changed={answerChanges(step)}>
      <Switch
        checked={step.askQuestions === true}
        onChange={(on) => onChange(on ? { ...step, askQuestions: true } : withoutKey(withoutKey(step, 'askQuestions'), 'whenNobodyAnswers'))}
        label="May ask you questions"
        description="When the model is unsure it asks, with suggested answers. The run only stops if it asked something."
      />
      {step.askQuestions ? (
        <Field label="When nobody is there to answer">
          {(id) => (
            <Select id={id} value={step.whenNobodyAnswers ?? 'recommended'} onChange={(e) => onChange({ ...step, whenNobodyAnswers: e.target.value as 'recommended' | 'wait' })}>
              <option value="recommended">Take the model’s suggested answers and say so in the history</option>
              <option value="wait">Wait for me, however long that takes</option>
            </Select>
          )}
        </Field>
      ) : null}
      <Switch
        checked={step.reportFollowUps === true}
        onChange={(on) => onChange(on ? { ...step, reportFollowUps: true } : withoutKey(step, 'reportFollowUps'))}
        label="List what it leaves out"
        description="Other work the model noticed becomes follow-ups for you to start or dismiss. Nothing starts by itself."
      />
      <RememberSwitch step={step} onChange={onChange} />
    </MoreOptions>
  )
}
