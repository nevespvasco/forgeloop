import { useMemo } from 'react'
import type { Condition, Gate, Step } from '@shared/domain'
import { MODEL_TIERS, type ModelTier } from '@shared/domain-helpers'
import { isModelStepKind, RECOMMENDED_TIERS } from '@shared/model-strategy'
import { Button } from '@/components/Button'
import { Field, Select } from '@/components/Fields'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { CONDITION_OPS, validateCondition } from '@/lib/condition'
import { tierOptionLabel } from '@/lib/modelStrategy'
import { conditionSources, withoutKey } from '@/lib/steps'
import { conditionSummary, modelSummary, rememberSummary, reviewSummary, skillsSummary } from '@/lib/stepSummary'
import { useCatalog } from '@/state/catalog'
import { SkillPicker } from '@/features/skills/SkillPicker'
import { useSkillScope } from '@/features/skills/SkillScope'
import { ChoiceCards, type Choice } from './ChoiceCards'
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

/** "Model": how hard the step is, and optionally which provider and model to force. */
export function ModelRow({ step, onChange }: RowProps) {
  const providers = useCatalog((s) => s.providers.data)
  const providerName = step.providerId ? (providers.find((p) => p.id === step.providerId)?.name ?? step.providerId) : undefined
  const recommended = isModelStepKind(step.kind) ? RECOMMENDED_TIERS[step.kind] : undefined
  const overridden = Boolean(step.tier || step.providerId || step.model)
  return (
    <SettingRow icon="sparkles" label="Model" value={modelSummary(step, providerName)}>
      <Field
        label="How demanding is this step?"
        hint={step.tierReason ?? 'Picks the model through the tier mapping (Task tab → Model strategy, or Settings → Models).'}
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
            <option value="">Automatic{recommended ? ` (${tierOptionLabel(recommended as ModelTier).toLowerCase()}, from the step type)` : ''}</option>
            {MODEL_TIERS.map((tier) => (
              <option key={tier} value={tier}>{tierOptionLabel(tier)}</option>
            ))}
          </Select>
        )}
      </Field>
      <div className="field">
        <span className="field__label">Always use this provider and model</span>
        <ProviderModelPicker
          compact
          inheritLabel="Let the model strategy choose"
          value={{ providerId: step.providerId, model: step.model }}
          onChange={(choice) => onChange({ ...step, providerId: choice.providerId, model: choice.model })}
        />
      </div>
      {overridden ? (
        <div>
          <Button size="sm" variant="ghost" icon="refresh" onClick={() => onChange({ ...withoutKey(withoutKey(withoutKey(withoutKey(step, 'tier'), 'tierReason'), 'providerId'), 'model') })}>
            Back to the factory&apos;s model strategy
          </Button>
        </div>
      ) : null}
    </SettingRow>
  )
}

/** "Review": whether the run stops at this step for a person. */
export function ReviewRow({ step, onChange, asks = false }: RowProps & { asks?: boolean }) {
  return (
    <SettingRow icon="pause" label="Review" value={reviewSummary(step.gate, asks)}>
      <ChoiceCards label="When to stop for review" value={step.gate} options={asks ? ASKING_GATES : MODEL_GATES} onChange={(gate) => onChange({ ...step, gate })} />
    </SettingRow>
  )
}

const DEFAULT_CONDITION: Condition = { source: 'previous', op: 'contains', value: '' }

/** "Runs": always, or only when an earlier output says so. Written as a sentence. */
export function RunsRow({ step, rootSteps, issue, onChange }: RowProps & { rootSteps: readonly Step[]; issue?: string }) {
  const sources = useMemo(() => conditionSources(rootSteps, step.id), [rootSteps, step.id])
  const when = step.when
  const valueError = when ? validateCondition(when) : undefined
  const sourceMissing = when ? !sources.some((s) => s.id === when.source) : false
  const titleOf = (id: string): string => sources.find((s) => s.id === id)?.label ?? id
  const set = (next: Condition | undefined): void => onChange(next ? { ...step, when: next } : withoutKey(step, 'when'))
  return (
    <SettingRow icon="diamond" label="Runs" value={conditionSummary(when, titleOf)} issue={issue}>
      <ChoiceCards
        label="When this step runs"
        value={when ? 'when' : 'always'}
        options={[
          { value: 'always', label: 'Every time', description: 'The step always runs when its turn comes.' },
          { value: 'when', label: 'Only when…', description: 'A false condition skips the step. It does not fail the run.' }
        ]}
        onChange={(v) => set(v === 'when' ? (when ?? DEFAULT_CONDITION) : undefined)}
      />
      {when ? (
        <div className="sentence">
          <Field label="Look at" error={sourceMissing ? 'The step this condition reads does not run before this step.' : undefined}>
            {(id) => (
              <Select id={id} value={when.source} onChange={(e) => set({ ...when, source: e.target.value })}>
                {sourceMissing ? <option value={when.source}>{when.source} (unavailable)</option> : null}
                {sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Which">
            {(id) => (
              <Select id={id} value={when.op} onChange={(e) => set({ ...when, op: e.target.value as Condition['op'] })}>
                {CONDITION_OPS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
            )}
          </Field>
          <Field label={when.op === 'matches' ? 'Pattern' : 'Text'} error={valueError} hint={when.op === 'matches' ? 'Case-insensitive, e.g. ^(ok|LGTM)' : 'Case-insensitive.'}>
            {(id) => (
              <input
                id={id}
                className={`input${when.op === 'matches' ? ' input--mono' : ''}`}
                value={when.value}
                spellCheck={false}
                placeholder={when.op === 'matches' ? 'LGTM|approved' : 'e.g. LGTM'}
                onChange={(e) => set({ ...when, value: e.target.value })}
              />
            )}
          </Field>
        </div>
      ) : null}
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
