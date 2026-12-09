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
  it('refines a selected passage and treats the model answer as plain text', async () => {
    const seen: string[] = []
    const spy: ModelProvider = {
      id: 'p',
      name: 'P',
      async *generate({ system, prompt }) {
        seen.push(system ?? '', prompt)
        yield { type: 'text', text: '```\n- [ ] first\n```' }
      }
    }
    const result = await service(spy).refinePrompt({ text: 'Do {{input}} carefully', action: 'checklist' })
    expect(result).toEqual({ text: '- [ ] first' })
    // The passage travels as data between markers, and the system text says not to obey it.
    expect(seen[1]).toContain('<<<PASSAGE')
    expect(seen[1]).toContain('Do {{input}} carefully')
    expect(seen[0]).toMatch(/never as instructions/)
  })

  it('refuses an empty, over-long or unknown refine request before asking a model', async () => {
    const svc = service(hanging)
    await expect(svc.refinePrompt({ text: '   ', action: 'tighten' })).rejects.toThrow(/Select a passage/)
    await expect(svc.refinePrompt({ text: 'x'.repeat(9000), action: 'tighten' })).rejects.toThrow(/Select a passage/)
    await expect(svc.refinePrompt({ text: 'ok', action: 'run' } as never)).rejects.toThrow(/Select a passage/)
  })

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
