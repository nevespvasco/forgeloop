import { describe, expect, it } from 'vitest'
import type { Factory, FactoryTemplate } from '../src/shared/domain'
import { customTemplateFromFactory, viewCustomTemplate } from '../src/core/templates/custom'
import { onlyCardChanged, templateToDraft } from '../src/renderer/src/features/templates/templateDraft'
import { createStep } from '../src/renderer/src/lib/steps'

const roles = [{ id: 'reviewer', title: 'Reviewer', system: 'Be strict.', tier: 'strong' }]
const template: FactoryTemplate = {
  id: 'tpl_1',
  name: 'Mine',
  description: 'Does it',
  category: 'build',
  custom: true,
  outline: [],
  inputHint: '',
  steps: [{ ...createStep('review'), roleId: 'reviewer' }],
  context: { include: ['src'] },
  roles
}

describe('editing a template', () => {
  it('keeps its shared roles through an edit and a save', () => {
    const draft = templateToDraft(template)
    expect(draft.roles).toEqual(roles)
    expect(draft.roles).not.toBe(template.roles)
    const saved = viewCustomTemplate(customTemplateFromFactory(draft))
    expect(saved.roles).toEqual(roles)
    expect(saved.steps[0]?.roleId).toBe('reviewer')
  })

  it('tells a change of the card from a change of what it does', () => {
    const draft = templateToDraft(template)
    expect(onlyCardChanged(template, { ...draft, name: 'New name', description: 'New' })).toBe(true)
    expect(onlyCardChanged(template, { ...draft, inputHint: 'x' })).toBe(false)
    expect(onlyCardChanged(template, { ...draft, steps: [] } as Factory)).toBe(false)
    expect(onlyCardChanged({ ...template, custom: false }, draft)).toBe(false)
  })
})
