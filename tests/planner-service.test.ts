import { describe, expect, it } from 'vitest'
import type { ModelProvider } from '../src/core/providers/types'
import { createPlannerService, type PlannerServiceDeps } from '../src/core/planner-service'

/** A model that never answers until it is told to stop. */
const hanging: ModelProvider = {
  id: 'p',
  name: 'P',
  async *generate({ signal }) {
    await new Promise<void>((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted by the planner timeout'))))
    yield { type: 'text', text: '' }
  }
}

const answering = (text: string): ModelProvider => ({
  id: 'p',
  name: 'P',
  async *generate() {
    yield { type: 'text', text }
  }
})

function service(provider: ModelProvider, extra: Partial<PlannerServiceDeps> = {}) {
  return createPlannerService({
    registry: { resolve: async () => ({ provider, model: 'm' }) } as unknown as PlannerServiceDeps['registry'],
    settings: { get: async () => ({ contextIgnore: [] }) } as unknown as PlannerServiceDeps['settings'],
    skills: { list: async () => ({ skills: [{ name: 'review' }, { name: 'tests' }] }) } as unknown as PlannerServiceDeps['skills'],
    assist: { available: async () => false } as unknown as PlannerServiceDeps['assist'],
    timeoutMs: 30,
    ...extra
  })
}

describe('PlannerService', () => {
  it('needs a goal', async () => {
    await expect(service(answering('[]')).breakdown({ goal: '   ' })).rejects.toThrow('Describe the goal first.')
  })

  it('gives up on a model that never answers instead of hanging', async () => {
    await expect(service(hanging).breakdown({ goal: 'Build it' })).rejects.toThrow(/Could not break down the goal/)
    await expect(service(hanging).suggestTiers({ steps: [{ id: 'a', title: 'A', kind: 'plan' }] } as never)).rejects.toThrow()
  })

  it('refuses a malformed setup request before it asks a model anything', async () => {
    await expect(service(hanging).proposeSetup({ task: '' } as never)).rejects.toThrow(/Write the task first/)
    await expect(service(hanging).suggestTiers({ steps: 'x' } as never)).rejects.toThrow(/cannot be rated/)
  })
})
