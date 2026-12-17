import { useEffect, useMemo, useState } from 'react'
import type { Condition, Gate, Step } from '@shared/domain'
import { type ModelTier } from '@shared/domain-helpers'
import { isModelStepKind, RECOMMENDED_TIERS } from '@shared/model-strategy'
import { Button } from '@/components/Button'
import { Field, Select, TextInput } from '@/components/Fields'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { CONDITION_OPS, TEXT_CONDITION_OPS, validateCondition } from '@/lib/condition'
import { tierOptionLabel } from '@/lib/modelStrategy'
import { useLevels } from '@/lib/useLevels'
import { choiceValue, conditionSources, gateChoiceSources, withoutKey } from '@/lib/steps'
import { conditionSummary, modelSummary, questionsSummary, rememberSummary, reviewSummary, skillsSummary } from '@/lib/stepSummary'
import { useCatalog } from '@/state/catalog'
import { useTypesafeStatus } from '@/state/integrations'
import { SkillPicker } from '@/features/skills/SkillPicker'
import { useSkillScope } from '@/features/skills/SkillScope'
import { ChoiceCards, type Choice } from './ChoiceCards'
import { useRoles } from './rolesContext'
import { JudgedFields } from './JudgedFields'
import { SettingRow, SettingSwitch } from './SettingRow'

interface RowProps {
  step: Step
  onChange(step: Step): void
}

const MODEL_GATES: Choice<Gate>[] = [
  { value: 'none', label: 'Run on its own', description: 'Goes straight on to the next step.' },
  { value: 'before', label: 'Check the request first', description: 'Pauses before the model is called, so you can read the exact prompt and approve it or stop the run.' },
  { value: 'after', label: 'Check the answer after', description: 'Pauses after the model answers, so you can read and edit the output before it goes on.' }
]

/** Steps that run something on this machine already ask first, so "run on its own" is worded as what really happens. */
const ASKING_GATES: Choice<Gate>[] = [
  { value: 'none', label: 'Ask once, then run', description: 'Asks before it runs, unless this factory trusts commands (Safety and budget tab).' },
  { value: 'before', label: 'Always check first', description: 'Pauses before it runs so you can read what it will do, whatever the factory trusts.' },
  { value: 'after', label: 'Also check the result', description: 'Asks first as well, then pauses to read the result before it goes on.' }
]

type ModelMode = 'tier' | 'fixed'

const MODEL_MODES: Choice<ModelMode>[] = [
  { value: 'tier', label: 'By how demanding it is', description: 'A level picks the model: the preset, or the provider’s table in Settings → Models, says which one. Loops can escalate it.' },
  { value: 'fixed', label: 'Always one model', description: 'This step always uses the model you name, whatever the preset or tier says.' }
]

/**
 * "Model": either a tier (with, optionally, the provider to take that tier from) or one fixed model. Never both: with a
 * model named, the tier would never be read, so choosing one clears the other.
 */
export function ModelRow({ step, onChange }: RowProps) {
  const providers = useCatalog((s) => s.providers.data)
  const levels = useLevels()
  // A level that was deleted stays visible on the step (it then runs as Automatic) until the user picks another.
  const orphan = step.tier && !levels.some((l) => l.id === step.tier) ? step.tier : undefined
  const providerName = step.providerId ? (providers.find((p) => p.id === step.providerId)?.name ?? step.providerId) : undefined
  const recommended = isModelStepKind(step.kind) ? RECOMMENDED_TIERS[step.kind] : undefined
  const overridden = Boolean(step.tier || step.providerId || step.model)
  // Kept locally so "Always one model" stays chosen while its model box is still empty.
  const [mode, setMode] = useState<ModelMode>(step.model?.trim() ? 'fixed' : 'tier')
  useEffect(() => {
    if (step.model?.trim()) setMode('fixed')
  }, [step.model])

  const choose = (next: ModelMode): void => {
    setMode(next)
    // Only the value the other mode would ignore is cleared; switching alone changes nothing that is saved.
    if (next === 'fixed' && (step.tier || step.tierReason)) onChange(withoutKey(withoutKey(step, 'tier'), 'tierReason'))
    else if (next === 'tier' && step.model) onChange(withoutKey(step, 'model'))
  }

  return (
    <SettingRow icon="sparkles" label="Model" value={modelSummary(step, providerName)}>
      <ChoiceCards label="How this step picks its model" value={mode} options={MODEL_MODES} onChange={choose} />
      {mode === 'tier' ? (
        <>
          <Field
            label="How demanding is this step?"
            hint={step.tierReason ?? 'Picks the model through the preset’s levels (Task tab → Model strategy, or Settings → Models).'}
          >
            {(id) => (
              <Select
                id={id}
                value={step.tier ?? ''}
                onChange={(e) => {
                  const { tier: _tier, tierReason: _reason, ...rest } = step
                  onChange(e.target.value ? { ...rest, tier: e.target.value as ModelTier } : rest)
                }}
              >
                <option value="">Automatic{recommended ? ` (${tierOptionLabel(recommended as ModelTier, levels).toLowerCase()}, from the step type)` : ''}</option>
                {orphan ? <option value={orphan}>{orphan} (deleted: runs as Automatic)</option> : null}
                {levels.map((level) => (
                  <option key={level.id} value={level.id}>{level.label}</option>
                ))}
              </Select>
            )}
          </Field>
          <ProviderModelPicker
            compact
            hideModel
            inheritLabel="The factory’s provider"
            value={{ providerId: step.providerId }}
            onChange={(choice) => onChange(choice.providerId ? { ...step, providerId: choice.providerId } : withoutKey(step, 'providerId'))}
          />
        </>
      ) : (
        <ProviderModelPicker
          compact
          inheritLabel="The factory’s provider"
          value={{ providerId: step.providerId, model: step.model }}
          onChange={(choice) => onChange({ ...withoutKey(withoutKey(step, 'tier'), 'tierReason'), providerId: choice.providerId, model: choice.model })}
        />
      )}
      {overridden ? (
        <div>
          <Button
            size="sm"
            variant="ghost"
            icon="refresh"
            onClick={() => {
              setMode('tier')
              onChange({ ...withoutKey(withoutKey(withoutKey(withoutKey(step, 'tier'), 'tierReason'), 'providerId'), 'model') })
            }}
          >
            Back to the factory&apos;s model strategy
          </Button>
        </div>
      ) : null}
    </SettingRow>
  )
}

/** "Role": the factory role this step takes (ADR-0146). Its instructions come first; its level replaces the step's own. */
export function RoleRow({ step, onChange }: RowProps) {
  const roles = useRoles()
  const role = roles.find((r) => r.id === step.roleId)
  if (roles.length === 0 && !step.roleId) return null
  const value = step.roleId ? (role?.title ?? `${step.roleId} (missing)`) : 'None'
  const pick = (id: string): void => {
    if (!id) return onChange(withoutKey(step, 'roleId'))
    const next = roles.find((r) => r.id === id)
    // A role with a level decides the level: the step's own one would otherwise win and hide it.
    const base = next?.tier ? withoutKey(withoutKey(step, 'tier'), 'tierReason') : step
    onChange({ ...base, roleId: id })
  }
  return (
    <SettingRow icon="bookmark" label="Role" value={value} issue={step.roleId && !role ? 'This role was removed from the workflow.' : undefined}>
      <Field label="Role" hint="The role’s instructions come before this step’s own; what you set on this step still wins.">
        {(id) => (
          <Select id={id} value={step.roleId ?? ''} onChange={(e) => pick(e.target.value)}>
            <option value="">No role</option>
            {step.roleId && !role ? <option value={step.roleId}>{step.roleId} (missing)</option> : null}
            {roles.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
          </Select>
        )}
      </Field>
    </SettingRow>
  )
}

/** "Review": whether the run stops at this step for a person, only when a condition holds, and whether the person picks an answer. */
export function ReviewRow({ step, rootSteps = [], onChange, asks = false, issue }: RowProps & { asks?: boolean; rootSteps?: readonly Step[]; issue?: string }) {
  const sources = useMemo(() => conditionSources(rootSteps, step.id), [rootSteps, step.id])
  const gateSources = useMemo(() => gateChoiceSources(rootSteps, step.id), [rootSteps, step.id])
  const open = step.gate !== 'none'
  const choices = step.gateChoices
  const summary = [reviewSummary(step.gate, asks), open && step.gateWhen ? 'only when its condition holds' : '', open && choices ? `you choose: ${choices.map((c) => c.label).join(' / ')}` : '']
    .filter(Boolean)
    .join(' · ')
  // An answer keeps the value it was created with, so renaming it never breaks a condition or a route that reads it.
  const setChoices = (labels: string[]): void => {
    const next: { value: string; label: string }[] = []
    labels.forEach((label, i) => {
      const kept = choices?.[i]?.value
      next.push({ value: kept && !next.some((c) => c.value === kept) ? kept : choiceValue(label, [...next.map((c) => c.value), ...(choices ?? []).map((c) => c.value)]), label })
    })
    onChange({ ...step, gateChoices: next })
  }
  return (
    <SettingRow icon="pause" label="Review" value={summary} issue={issue}>
      <ChoiceCards label="When to stop for review" value={step.gate} options={asks ? ASKING_GATES : MODEL_GATES} onChange={(gate) => onChange({ ...step, gate })} />
      {open ? (
        <>
          <ChoiceCards
            label="Stop every time?"
            value={step.gateWhen ? 'when' : 'always'}
            options={[
              { value: 'always', label: 'Every time', description: 'The run waits for you at this step on every run.' },
              { value: 'when', label: 'Only when…', description: step.gate === 'before' ? 'Only when the input matches, for example when the plan mentions a schema change.' : 'Only when the answer matches, for example when it mentions a schema change.' }
            ]}
            onChange={(v) => onChange(v === 'when' ? { ...step, gateWhen: step.gateWhen ?? { source: 'previous', op: 'contains', value: '' } } : withoutKey(step, 'gateWhen'))}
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
          {asks ? null : <ChoiceCards
            label="What you answer"
            value={choices ? 'choose' : 'approve'}
            options={[
              { value: 'approve', label: 'Approve or stop', description: 'One Approve button.' },
              { value: 'choose', label: 'Pick an answer', description: 'Buttons with your own words, such as Approve and Send back. A later step or route can read which one you picked. Never answered automatically.' }
            ]}
            onChange={(v) => (v === 'choose' ? setChoices(choices?.map((c) => c.label) ?? ['Approve', 'Send back']) : onChange(withoutKey(step, 'gateChoices')))}
          />}
          {choices && !asks ? (
            <div className="sentence">
              {choices.map((c, i) => (
                <Field key={i} label={`Answer ${i + 1}`} hint={`Read as “${c.value}”`}>
                  {(id) => (
                    <TextInput id={id} value={c.label} maxLength={60} onChange={(e) => setChoices(choices.map((o, j) => (j === i ? e.target.value : o.label)))} />
                  )}
                </Field>
              ))}
              <Button size="sm" icon="plus" disabled={choices.length >= 5} onClick={() => setChoices([...choices.map((c) => c.label), 'Another answer'])}>
                Add an answer
              </Button>
              <Button size="sm" icon="trash" disabled={choices.length <= 2} onClick={() => setChoices(choices.slice(0, -1).map((c) => c.label))}>
                Remove the last
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </SettingRow>
  )
}

/** The fields of one condition: which output, which test, and the text or the AI question. Shared by "Runs" and a route's choices. */
export function ConditionFields({
  when,
  sources,
  gateSources = [],
  textOnly = false,
  onChange
}: {
  when: Condition
  sources: readonly { id: string; label: string }[]
  /** Earlier gates where a person chooses (ADR-0145): their choice can be read too. */
  gateSources?: readonly { id: string; label: string; values: string[] }[]
  /** No AI judgement (a gate's own condition). */
  textOnly?: boolean
  onChange(next: Condition): void
}) {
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
              {ops.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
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
          <Field label={when.op === 'matches' ? 'Pattern' : 'Text'} error={valueError} hint={when.op === 'matches' ? 'Case-insensitive, e.g. ^(ok|LGTM)' : 'Case-insensitive.'}>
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

export const DEFAULT_CONDITION: Condition = { source: 'previous', op: 'contains', value: '' }

/** "Runs": always, or only when an earlier output says so. Written as a sentence. */
export function RunsRow({ step, rootSteps, issue, onChange }: RowProps & { rootSteps: readonly Step[]; issue?: string }) {
  const sources = useMemo(() => conditionSources(rootSteps, step.id), [rootSteps, step.id])
  const gateSources = useMemo(() => gateChoiceSources(rootSteps, step.id), [rootSteps, step.id])
  const when = step.when
  const titleOf = (id: string): string => sources.find((s) => s.id === id)?.label ?? id
  const set = (next: Condition | undefined): void => onChange(next ? { ...step, when: next } : withoutKey(step, 'when'))
  return (
    <SettingRow icon="diamond" label="Runs" value={conditionSummary(when, titleOf)} issue={issue}>
      <ChoiceCards
        label="When this step runs"
        value={when ? 'when' : 'always'}
        options={[
          { value: 'always', label: 'Every time', description: 'This step always happens, right after the one before it.' },
          { value: 'when', label: 'Only when…', description: 'This step happens only if an earlier step’s answer says so, for example if it contains a word you choose. If not, it is left out and the rest still runs.' }
        ]}
        onChange={(v) => set(v === 'when' ? (when ?? DEFAULT_CONDITION) : undefined)}
      />
      {when ? <ConditionFields when={when} sources={sources} gateSources={gateSources} onChange={set} /> : null}
    </SettingRow>
  )
}

export function SkillsRow({ step, onChange }: RowProps) {
  const scope = useSkillScope()
  return (
    <SettingRow icon="layers" label="Skills" value={skillsSummary(step.skills, scope.factorySkills)}>
      <SkillPicker
        value={step.skills}
        inheritFrom={scope.factorySkills}
        kind={step.kind}
        projectPath={scope.projectPath}
        allowUserSkills={scope.allowUserSkills}
        onChange={(skills) => onChange(skills === undefined ? withoutKey(step, 'skills') : { ...withoutKey(step, 'skills'), skills })}
      />
    </SettingRow>
  )
}

export function RememberRow({ step, onChange }: RowProps) {
  return <SettingSwitch icon="bookmark" label="Remember" value={rememberSummary(step.remember)} checked={step.remember} onChange={(remember) => onChange({ ...step, remember })} />
}

const QUESTION_CHOICES: Choice<'off' | 'on'>[] = [
  { value: 'off', label: 'Never ask', description: 'The model decides on its own and the step goes on.' },
  { value: 'on', label: 'May ask me', description: 'If the model is unsure it asks, one question at a time with suggested answers. The run only pauses when it asked something.' }
]

const WHEN_NOBODY_CHOICES: Choice<'recommended' | 'wait'>[] = [
  { value: 'recommended', label: 'Use its suggestions', description: 'A scheduled or CI run has nobody to answer: it takes the model’s suggested answer to each question and says so in the history.' },
  { value: 'wait', label: 'Wait for me', description: 'The run stays paused until you answer, however long that takes.' }
]

/** Model steps: let the model say what it noticed and left out, as follow-ups a person can act on (ADR-0084). */
export function FollowUpsRow({ step, onChange }: RowProps) {
  return (
    <SettingRow icon="list" label="Follow-ups" value={step.reportFollowUps ? 'Reports what it leaves out' : 'Off'}>
      <ChoiceCards
        label="Follow-ups from the model"
        value={step.reportFollowUps ? 'on' : 'off'}
        options={FOLLOW_UP_CHOICES}
        onChange={(v) => (v === 'on' ? onChange({ ...step, reportFollowUps: true }) : onChange(withoutKey(step, 'reportFollowUps')))}
      />
    </SettingRow>
  )
}

const FOLLOW_UP_CHOICES: Choice<'on' | 'off'>[] = [
  { value: 'off', label: 'Off', description: 'Work the model notices but leaves out stays in the text of its answer.' },
  { value: 'on', label: 'List what it leaves out', description: 'The model lists other tasks it noticed. You start a run, draft a factory, open an issue or dismiss each one; nothing starts by itself.' }
]

/** Model steps: let the model stop and ask questions with suggested answers (ADR-0061). */
export function QuestionsRow({ step, onChange }: RowProps) {
  const set = (patch: Partial<Step>): void => onChange({ ...step, ...patch })
  return (
    <SettingRow icon="help" label="Questions" value={questionsSummary(step.askQuestions, step.whenNobodyAnswers)}>
      <ChoiceCards
        label="Questions from the model"
        value={step.askQuestions ? 'on' : 'off'}
        options={QUESTION_CHOICES}
        onChange={(v) => (v === 'on' ? set({ askQuestions: true }) : onChange(withoutKey(withoutKey(step, 'askQuestions'), 'whenNobodyAnswers')))}
      />
      {step.askQuestions ? (
        <ChoiceCards label="When nobody is there to answer" value={step.whenNobodyAnswers ?? 'recommended'} options={WHEN_NOBODY_CHOICES} onChange={(v) => set({ whenNobodyAnswers: v })} />
      ) : null}
    </SettingRow>
  )
}
