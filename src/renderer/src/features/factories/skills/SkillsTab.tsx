import { CardHeader } from '@nevespvasco/dark-ui-kit'
import { Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { SkillPicker } from '@/features/skills/SkillPicker'
import { confirm } from '@/state/confirm'
import { SaveAsDefault } from '../SaveAsDefault'
import type { FactoryDraft } from '../useFactoryDraft'
import { InfoTip } from '@/components/InfoTip'
import { Card } from '@/components/Card'

/** Default skills for the factory's model steps, and the per-factory opt-in to the user's own skills. */
export function FactorySkills({ draft }: { draft: FactoryDraft }) {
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
    <Card as="section" className="factory-settings" aria-label="Skills">
      <CardHeader
        icon={<Icon name="sparkles" size={18} />}
        title="Skills"
        description="A method the model follows, such as a security audit."
        action={<SaveAsDefault factory={factory} section="skills" />}
      />
      <div className="stack">
        <p className="muted">
          Skills teach the model a method, such as a security audit. Pick defaults here; any step can choose its own.{' '}
          <InfoTip topic="skills" text="The skill text is added to the step's system prompt and counts toward its tokens." />
        </p>
        {factory.skills === undefined ? <p className="muted">Not chosen yet. You will be asked before the first run.</p> : null}
        <SkillPicker
          label="Default skills for model steps"
          value={factory.skills ?? []}
          projectPath={factory.context.projectPath}
          allowUserSkills={factory.allowUserSkills === true}
          onChange={(skills) =>
            update((f) => {
              // An empty list is kept: it records "decided: none", so the first run does not ask again.
              return { ...f, skills: skills ?? [] }
            })
          }
        />
        <Switch
          checked={factory.allowUserSkills === true}
          onChange={(on) => void setUserSkills(on)}
          label="Allow my own skills (~/.claude/skills) in this factory"
          description="Off by default. You can also allow them for every factory in Settings → Skills."
        />
      </div>
    </Card>
  )
}
