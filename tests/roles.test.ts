import { describe, expect, it } from 'vitest'
import { FactorySchema } from '../src/shared/domain'
import { applyRoles, roleIdFor, roleProblem, withRole } from '../src/shared/roles-helpers'
import { toImported, toPortable } from '../src/shared/factory-portability'
import { resolveStepModel } from '../src/shared/model-strategy'
import { createRun, executeRun } from '../src/core/engine/engine'
import { factory, host, scripted, step } from './engine-helpers'

const reviewer = { id: 'reviewer', title: 'Reviewer', system: 'You are a strict reviewer.', tier: 'strong', effort: 'high' as const, skills: ['review'] }

describe('named roles (ADR-0146)', () => {
  it('fills only what the step left unset, and puts the role’s instructions first', () => {
    expect(withRole({ roleId: 'reviewer', system: '' }, [reviewer])).toMatchObject({ system: 'You are a strict reviewer.', tier: 'strong', effort: 'high', skills: ['review'] })
    expect(withRole({ roleId: 'reviewer', system: 'Check the tests.', tier: 'fast', skills: [] }, [reviewer])).toMatchObject({
      system: 'You are a strict reviewer.\n\nCheck the tests.',
      tier: 'fast',
      skills: []
    })
    // A step that picked its own provider or model keeps both; the role's pair is taken only whole.
    const withModel = { ...reviewer, providerId: 'p2', model: 'big' }
    expect(withRole({ roleId: 'reviewer', providerId: 'p1' }, [withModel])).toMatchObject({ providerId: 'p1' })
    expect(withRole<{ roleId: string; providerId: string; model?: string }>({ roleId: 'reviewer', providerId: 'p1' }, [withModel]).model).toBeUndefined()
    expect(withRole({ roleId: 'reviewer' }, [withModel])).toMatchObject({ providerId: 'p2', model: 'big' })
  })

  it('reaches steps inside loops and groups, and leaves a step with an unknown role as it is', () => {
    const f = applyRoles({ roles: [reviewer], steps: [{ roleId: 'nobody', system: 'x' }, { steps: [{ roleId: 'reviewer' }] }] })
    expect(f.steps[0]).toEqual({ roleId: 'nobody', system: 'x' })
    expect(f.steps[1]?.steps?.[0]).toMatchObject({ tier: 'strong' })
    expect(roleProblem('nobody', [reviewer])).toMatch(/not one of this workflow's roles/)
    expect(roleProblem('reviewer', [reviewer])).toBeUndefined()
    expect(roleIdFor('Code Reviewer!', ['code-reviewer'])).toBe('code-reviewer-2')
  })

  it('is applied when a run is created: the model gets the role’s instructions and the run keeps them', async () => {
    const provider = scripted(() => 'ok')
    const { skills: _none, ...noSkills } = reviewer
    const f = { ...factory([step({ id: 'check', prompt: 'look', roleId: 'reviewer', system: 'Only the diff.' })]), roles: [noSkills] }
    const run = createRun(f, 'task')
    expect(run.factory.steps[0]?.system).toBe('You are a strict reviewer.\n\nOnly the diff.')
    const done = await executeRun({ run, host: host(provider).h, signal: new AbortController().signal })
    expect(done.error).toBeUndefined()
    expect(provider.requests[0]?.system).toContain('You are a strict reviewer.')
    expect(provider.requests[0]?.system).toContain('Only the diff.')
  })

  it('decides the step’s level in model resolution, as in a run', () => {
    const resolution = resolveStepModel({
      step: { kind: 'review', roleId: 'reviewer' },
      factory: { providerId: 'p1', tierModels: { strong: { providerId: 'p1', model: 'big' } }, roles: [FactorySchema.shape.roles.unwrap().element.parse(reviewer)] },
      providers: [{ id: 'p1', name: 'One', kind: 'ollama', enabled: true, models: [], defaultModel: 'small' }] as never
    })
    expect(resolution.model).toBe('big')
  })

  it('travel with an export, minus a level and a provider this machine does not have', () => {
    const f = FactorySchema.parse({
      id: 'f', name: 'n', createdAt: 1, updatedAt: 1,
      roles: [{ id: 'reviewer', title: 'Reviewer', system: 's', tier: 'level-mine', providerId: 'p-gone', model: 'm' }]
    })
    expect(toPortable(f).roles?.[0]).toEqual({ id: 'reviewer', title: 'Reviewer', system: 's', providerId: 'p-gone', model: 'm' })
    const imported = toImported(f, { newId: () => 'new', knownProviderIds: new Set(['p1']) })
    expect(imported.roles?.[0]).toEqual({ id: 'reviewer', title: 'Reviewer', system: 's' })
  })
})
