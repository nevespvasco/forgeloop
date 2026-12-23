import { useEffect, useState, type ReactNode } from 'react'
import type { Step } from '@shared/domain'
import type { ModelTier } from '@shared/domain-helpers'
import { isModelStepKind, RECOMMENDED_TIERS } from '@shared/model-strategy'
import { Field, Select } from '@/components/Fields'
import { MoreOptions } from '@/components/MoreOptions'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { SkillPicker } from '@/features/skills/SkillPicker'
import { useSkillScope } from '@/features/skills/SkillScope'
import { tierOptionLabel } from '@/lib/modelStrategy'
import { withoutKey } from '@/lib/steps'
import { useLevels } from '@/lib/useLevels'
import { useCatalog } from '@/state/catalog'
import { useRoles } from './rolesContext'
import { useStepsEnv } from './stepsEnv'

interface RowProps {
  step: Step
  onChange(step: Step): void
}

const EXACT = '__exact__'

/** The step's own model choices taken away: it follows the factory again. */
const followFactory = (step: Step): Step => withoutKey(withoutKey(withoutKey(withoutKey(step, 'tier'), 'tierReason'), 'providerId'), 'model')

/**
 * The model of one step: what the factory decides, a level, or one exact model. Never two at once: with a model named the level would never
 * be read, so choosing one clears the other.
 */
function ModelFields({ step, onChange }: RowProps) {
  const levels = useLevels()
  const env = useStepsEnv()
  const now = env.models.get(step.id)
  // A level that was deleted stays visible on the step (it then runs as Automatic) until the user picks another.
  const orphan = step.tier && !levels.some((l) => l.id === step.tier) ? step.tier : undefined
  const recommended = isModelStepKind(step.kind) ? RECOMMENDED_TIERS[step.kind] : undefined
  // Kept locally so "One exact model" stays chosen while its model box is still empty.
  const [exact, setExact] = useState(Boolean(step.model?.trim()))
  useEffect(() => {
    if (step.model?.trim()) setExact(true)
  }, [step.model])

  const choose = (value: string): void => {
    setExact(value === EXACT)
    const bare = withoutKey(withoutKey(step, 'tier'), 'tierReason')
    if (value === EXACT) onChange(bare)
    else if (value === '') onChange(followFactory(step))
    else onChange({ ...withoutKey(bare, 'model'), tier: value as ModelTier })
  }
  const hint = exact
    ? 'Always this model, whatever the factory’s preset says.'
    : step.tier && env.singleModel
      ? 'This factory uses one model for every step (Models tab), so the level is not used.'
      : [step.tierReason, now ? `Would use ${now} now.` : undefined].filter(Boolean).join(' ') || undefined

  return (
    <>
      <Field label="Model" hint={hint}>
        {(id) => (
          <Select id={id} value={exact ? EXACT : (step.tier ?? '')} onChange={(e) => choose(e.target.value)}>
            <option value="">Follow the factory{recommended && !env.singleModel ? ` (${tierOptionLabel(recommended as ModelTier, levels).toLowerCase()} for this type)` : ''}</option>
            {orphan ? <option value={orphan}>{orphan} (deleted: follows the factory)</option> : null}
            <optgroup label="A level">
              {levels.map((level) => <option key={level.id} value={level.id}>{level.label}</option>)}
            </optgroup>
            <option value={EXACT}>One exact model…</option>
          </Select>
        )}
      </Field>
      <ProviderModelPicker
        compact
        hideModel={!exact}
        inheritLabel="The factory’s provider"
        value={{ providerId: step.providerId, ...(exact ? { model: step.model } : {}) }}
        onChange={(choice) => {
          const base = withoutKey(withoutKey(step, 'providerId'), 'model')
          onChange({ ...base, ...(choice.providerId ? { providerId: choice.providerId } : {}), ...(exact && choice.model ? { model: choice.model } : {}) })
        }}
      />
    </>
  )
}

/** The factory role this step takes (ADR-0146). Its instructions come first; its level replaces the step's own. */
function RoleField({ step, onChange }: RowProps) {
  const roles = useRoles()
  const role = roles.find((r) => r.id === step.roleId)
  if (roles.length === 0 && !step.roleId) return null
  const pick = (id: string): void => {
    if (!id) return onChange(withoutKey(step, 'roleId'))
    const next = roles.find((r) => r.id === id)
    // A role with a level decides the level: the step's own one would otherwise win and hide it.
    const base = next?.tier ? withoutKey(withoutKey(step, 'tier'), 'tierReason') : step
    onChange({ ...base, roleId: id })
  }
  return (
    <Field label="Shared role" hint="Its instructions come before this step’s own." error={step.roleId && !role ? 'This role was removed from the factory. Pick another, or none.' : undefined}>
      {(id) => (
        <Select id={id} value={step.roleId ?? ''} onChange={(e) => pick(e.target.value)}>
          <option value="">No role</option>
          {step.roleId && !role ? <option value={step.roleId}>{step.roleId} (removed)</option> : null}
          {roles.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
        </Select>
      )}
    </Field>
  )
}

interface Props extends RowProps {
  /** Pull requests take no role. */
  withRole?: boolean
  systemIssues: number
  /** The system prompt, edited like the instructions. */
  children: ReactNode
}

/** Which model does the step, with which role, skills and standing instructions. */
export function ModelSettings({ step, withRole = true, systemIssues, children, onChange }: Props) {
  const scope = useSkillScope()
  const roles = useRoles()
  const providers = useCatalog((s) => s.providers.data)
  const levels = useLevels()
  const role = roles.find((r) => r.id === step.roleId)
  const provider = step.providerId ? (providers.find((p) => p.id === step.providerId)?.name ?? step.providerId) : undefined
  const changed = [
    step.model?.trim() ? `Always ${step.model}` : step.tier ? tierOptionLabel(step.tier, levels) : undefined,
    provider,
    withRole && step.roleId ? `Role: ${role?.title ?? step.roleId}` : undefined,
    step.skills === undefined ? undefined : step.skills.length > 0 ? `Skills: ${step.skills.join(', ')}` : 'No skills',
    step.system.trim() ? 'Has a system prompt' : undefined
  ]
  const issue = withRole && step.roleId && !role ? 'Its role was removed' : systemIssues > 0 ? 'Check the system prompt' : undefined
  return (
    <MoreOptions label="Model and skills" changed={changed} issue={issue}>
      <ModelFields step={step} onChange={onChange} />
      {withRole ? <RoleField step={step} onChange={onChange} /> : null}
      <SkillPicker
        value={step.skills}
        inheritFrom={scope.factorySkills}
        kind={step.kind}
        projectPath={scope.projectPath}
        allowUserSkills={scope.allowUserSkills}
        onChange={(skills) => onChange(skills === undefined ? withoutKey(step, 'skills') : { ...withoutKey(step, 'skills'), skills })}
      />
      {children}
    </MoreOptions>
  )
}
