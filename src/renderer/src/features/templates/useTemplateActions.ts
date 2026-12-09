import { useState } from 'react'
import type { Factory, FactoryTemplate } from '@shared/domain'
import { api } from '@/api'
import { openFactory } from '@/features/factories/newFactory'
import { askFactoryIdentity } from '@/state/identity'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { errorMessage } from '@/lib/errors'
import { withSkills, type TemplateSkillHint } from '@/lib/templateSkills'

/** Skills chosen for the template's steps: hint index → skill name. */
export interface SkillChoice {
  hints: readonly TemplateSkillHint[]
  chosen: Record<number, string | undefined>
}

/** What a template can do: make a factory from it, restore the original of an edited built-in, delete one of yours. */
export function useTemplateActions(template: FactoryTemplate, projectId: string, onChanged: () => void) {
  const [busy, setBusy] = useState(false)

  const use = async (skills?: SkillChoice): Promise<boolean> => {
    setBusy(true)
    try {
      // The name and description are asked now, when the factory is created (ADR-0046).
      const identity = await askFactoryIdentity({ name: template.name, description: template.description }, { projectId })
      if (!identity) {
        setBusy(false)
        return false
      }
      let factory: Factory = await api.factories.createFromTemplate(template.id, identity.name, projectId)
      if (identity.description !== factory.description) factory = await api.factories.save({ ...factory, description: identity.description })
      if (skills && Object.values(skills.chosen).some(Boolean)) factory = await api.factories.save({ ...factory, steps: withSkills(factory.steps, skills.hints, skills.chosen) })
      toast.success('Factory created', factory.name)
      // The project settles the folder, so the next thing to do is write the task.
      openFactory(factory, 'task')
      return true
    } catch (error) {
      toast.error('Could not create the factory', errorMessage(error))
      setBusy(false)
      return false
    }
  }

  const restore = async (): Promise<boolean> => {
    const ok = await confirm({
      title: `Restore the original “${template.name}”?`,
      message: 'Your edited version is deleted and the built-in template comes back. Factories already made from it are not affected.',
      confirmLabel: 'Restore original',
      danger: true
    })
    if (!ok || !template.replaces) return false
    try {
      await api.templates.restoreShipped(template.replaces)
      toast.success('Original restored', template.name)
      onChanged()
      return true
    } catch (error) {
      toast.error('Could not restore the original', errorMessage(error))
      return false
    }
  }

  const remove = async (): Promise<boolean> => {
    const ok = await confirm({
      title: `Delete template “${template.name}”?`,
      message: 'Factories already created from it are not affected.',
      confirmLabel: 'Delete template',
      danger: true
    })
    if (!ok) return false
    try {
      await api.templates.delete(template.id)
      toast.success('Template deleted', template.name)
      onChanged()
      return true
    } catch (error) {
      toast.error('Could not delete the template', errorMessage(error))
      return false
    }
  }

  return { busy, use, restore, remove }
}
