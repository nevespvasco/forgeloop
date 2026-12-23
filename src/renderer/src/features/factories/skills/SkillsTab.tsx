import { Switch } from '@/components/Fields'
import { MoreOptions } from '@/components/MoreOptions'
import { SettingsBlock } from '@/components/SettingsList'
import { SkillPicker } from '@/features/skills/SkillPicker'
import { confirm } from '@/state/confirm'
import { SaveAsDefault } from '../SaveAsDefault'
import type { FactoryDraft } from '../useFactoryDraft'

/**
 * The skills every model step uses unless it has its own, and the per-factory opt-in to the user's own skills. `template`: a template never
 * keeps that opt-in, so it is not offered there.
 */
export function FactorySkills({ draft, template = false }: { draft: FactoryDraft; template?: boolean }) {
  const { factory, update } = draft
  if (!factory) return null

  const setUserSkills = async (on: boolean): Promise<void> => {
    if (on) {
      const ok = await confirm({
        title: 'Let this factory use your own skills?',
        message: 'Skills in ~/.claude/skills become selectable for this factory. They are only used when picked, and each needs you to trust its content. This setting is never exported, and importing a factory resets it.',
        confirmLabel: 'Allow'
      })
      if (!ok) return
    }
    update((f) => {
      const { allowUserSkills: _old, ...rest } = f
      return on ? { ...rest, allowUserSkills: true } : rest
    })
  }

  return (
    <>
      <SettingsBlock title="Skills" description="A skill teaches the model a method, such as a security audit. Every model step uses the ones you tick, unless the step has its own.">
        {factory.skills === undefined && !template ? <p className="muted">Not chosen yet: you are asked before the first run.</p> : null}
        <SkillPicker
          label="Skills for every step"
          value={factory.skills ?? []}
          projectPath={factory.context.projectPath}
          allowUserSkills={factory.allowUserSkills === true}
          // An empty list is kept: it records "decided: none", so the first run does not ask again.
          onChange={(skills) => update((f) => ({ ...f, skills: skills ?? [] }))}
        />
      </SettingsBlock>
      {template ? null : (
        <MoreOptions changed={[factory.allowUserSkills === true && 'Your own skills are allowed']}>
          <Switch
            checked={factory.allowUserSkills === true}
            onChange={(on) => void setUserSkills(on)}
            label="Allow my own skills in this factory"
            description="The ones in ~/.claude/skills. For every factory: Settings → Skills."
          />
          <div><SaveAsDefault factory={factory} section="skills" /></div>
        </MoreOptions>
      )}
    </>
  )
}
