import { describe, expect, it } from 'vitest'
import { FactorySchema, StepSchema } from '../src/shared/domain'
import { harness } from './service-harness'
import { testProject } from './helpers'

/** Editing templates (ADR-0045): update one of yours, update a shipped one (your copy replaces it), or save a copy. */

const shapeOf = async (h: Awaited<ReturnType<typeof harness>>, patch: Record<string, unknown> = {}) => {
  const base = await h.api.factories.createFromTemplate('pr-description', undefined, await testProject(h.api))
  return FactorySchema.parse({
    ...base,
    steps: [StepSchema.parse({ id: 'a', title: 'Edited step', kind: 'custom', prompt: 'a' })],
    ...patch
  })
}

describe('templates.saveFromShape', () => {
  it('updates one of your templates in place, keeping its id', async () => {
    const h = await harness()
    const first = await h.api.templates.saveFromShape(await shapeOf(h), { mode: 'copy' }, { name: 'Mine' })
    const updated = await h.api.templates.saveFromShape(await shapeOf(h, { description: 'changed' }), { mode: 'update', id: first.id }, { name: 'Mine v2' })
    expect(updated.id).toBe(first.id)
    expect(updated.name).toBe('Mine v2')
    expect(updated.description).toBe('changed')
    expect((await h.api.templates.list()).filter((t) => t.custom)).toHaveLength(1)
  })

  it('a copy gets a new id and leaves the original alone', async () => {
    const h = await harness()
    const first = await h.api.templates.saveFromShape(await shapeOf(h), { mode: 'copy' }, { name: 'One' })
    const copy = await h.api.templates.saveFromShape(await shapeOf(h), { mode: 'copy' }, { name: 'Two' })
    expect(copy.id).not.toBe(first.id)
    expect((await h.api.templates.list()).filter((t) => t.custom).map((t) => t.name).sort()).toEqual(['One', 'Two'])
  })

  it('updating a shipped template makes your copy replace it in the gallery, and restoring brings it back', async () => {
    const h = await harness()
    const before = (await h.api.templates.list()).length
    const mine = await h.api.templates.saveFromShape(await shapeOf(h), { mode: 'update', id: 'pr-description' }, { name: 'My PR text' })
    expect(mine.replaces).toBe('pr-description')
    const list = await h.api.templates.list()
    expect(list.some((t) => t.id === 'pr-description')).toBe(false)
    expect(list.length).toBe(before)
    // A second update changes the same copy instead of adding another.
    const again = await h.api.templates.saveFromShape(await shapeOf(h, { description: 'v2' }), { mode: 'update', id: 'pr-description' })
    expect(again.id).toBe(mine.id)
    // Using the shipped id now gives the edited one.
    const made = await h.api.factories.createFromTemplate('pr-description', undefined, await testProject(h.api))
    expect(made.steps[0]?.title).toBe('Edited step')
    await h.api.templates.restoreShipped('pr-description')
    const restored = await h.api.templates.list()
    expect(restored.some((t) => t.id === 'pr-description')).toBe(true)
    expect(restored.some((t) => t.custom)).toBe(false)
  })

  it('refuses to update a template that does not exist', async () => {
    const h = await harness()
    await expect(h.api.templates.saveFromShape(await shapeOf(h), { mode: 'update', id: 'nope' })).rejects.toThrow(/not found/)
  })

  it('never keeps the project folder, the task, trust, the schedule, the budget or credential switches', async () => {
    const h = await harness()
    const shape = await shapeOf(h, {
      task: 'secret task',
      trustCommands: true,
      budget: { maxCostUsd: 5 },
      schedule: { enabled: true, kind: 'daily', at: '09:00', input: 'go' },
      context: { projectPath: '/work/shop', include: ['src'], exclude: [], maxBytes: 5000, includeTree: true, disabledDefaults: ['.env', '*.lock'] }
    })
    const saved = await h.api.templates.saveFromShape(shape, { mode: 'copy' })
    const made = await h.api.factories.createFromTemplate(saved.id, undefined, await testProject(h.api))
    expect(made.context.projectPath).not.toBe('/work/shop')
    // The project decides the files (ADR-0046).
    expect(made.context.include).toEqual([])
    expect(made.task).toBeUndefined()
    expect(made.trustCommands).toBeFalsy()
    expect(made.budget).toBeUndefined()
    expect(made.schedule).toBeUndefined()
  })

  it('carries the model strategy into the template and onto factories made from it, dropping providers that are gone', async () => {
    const h = await harness()
    const shape = await shapeOf(h, {
      modelStrategy: 'single',
      kindModels: { review: { providerId: 'ollama', model: 'a' }, plan: { providerId: 'gone', model: 'b' } },
      tierModels: { strong: { providerId: 'ollama', model: 'c' } }
    })
    const saved = await h.api.templates.saveFromShape(shape, { mode: 'copy' })
    expect(saved.modelStrategy).toBe('single')
    const made = await h.api.factories.createFromTemplate(saved.id, undefined, await testProject(h.api))
    expect(made.modelStrategy).toBe('single')
    expect(made.kindModels).toEqual({ review: { providerId: 'ollama', model: 'a' } })
    expect(made.tierModels).toEqual({ strong: { providerId: 'ollama', model: 'c' } })
  })
})
