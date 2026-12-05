import { describe, expect, it, vi } from 'vitest'
import { testProject } from './helpers'

// The mock uses `window.setTimeout` for latency; the node test environment has no window.
vi.stubGlobal('window', { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis), location: { search: '' } })
const { createMockApi } = await import('../src/renderer/src/api/mock')

describe('mock API: custom templates (dev:ui)', () => {
  it('saves a factory as a template, uses it, edits it and deletes it', async () => {
    const api = createMockApi()
    const [factory] = await api.factories.list()
    const saved = await api.templates.saveFromFactory(factory!.id, { name: 'Mine', category: 'docs' })
    expect(saved).toMatchObject({ name: 'Mine', category: 'docs', custom: true })
    expect((await api.templates.list()).at(-1)?.id).toBe(saved.id)

    const made = await api.factories.createFromTemplate(saved.id, undefined, await testProject(api))
    expect(made.templateId).toBe(saved.id)
    expect(made.projectId).toBeDefined()

    expect(await api.templates.update(saved.id, { name: 'Renamed' })).toMatchObject({ name: 'Renamed', category: 'docs' })
    await expect(api.templates.update('feature', { name: 'x' })).rejects.toThrow()

    await api.templates.delete(saved.id)
    expect((await api.templates.list()).some((t) => t.custom)).toBe(false)
  })
})
