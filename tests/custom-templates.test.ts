import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TEMPLATES } from '../src/core/templates'
import { customTemplateFromFactory } from '../src/core/templates/custom'
import { harness } from './service-harness'
import { testProject } from './helpers'

/** A factory with everything a template must NOT carry over set to something loud. */
async function loudFactory(h: Awaited<ReturnType<typeof harness>>) {
  const projectId = await testProject(h.api, '/home/someone/secret-project')
  const project = (await h.api.projects.get(projectId))!
  await h.api.projects.save({ ...project, context: { ...project.context, include: ['src'] } })
  const base = await h.api.factories.createFromTemplate('test-fix', 'Mine', projectId)
  return h.api.factories.save({
    ...base,
    description: 'my description',
    pinned: true,
    trustCommands: true,
    allowUserSkills: true,
    budget: { maxCostUsd: 3 },
    schedule: { enabled: true, kind: 'daily', at: '09:00', input: 'nightly' }
  })
}

describe('custom templates', () => {
  it('saves a factory as a template and lists it after the shipped ones', async () => {
    const h = await harness()
    const factory = await loudFactory(h)
    const saved = await h.api.templates.saveFromFactory(factory.id, { name: 'Nightly fixer', category: 'fix' })
    expect(saved).toMatchObject({ name: 'Nightly fixer', category: 'fix', custom: true, description: 'my description' })
    expect(saved.outline.length).toBeGreaterThan(0)

    const list = await h.api.templates.list()
    expect(list.slice(0, TEMPLATES.length).every((t) => !t.custom)).toBe(true)
    expect(list.at(-1)?.id).toBe(saved.id)
  })

  it('never stores the project folder, trust, schedule, budget, pin or own-skills opt-in', async () => {
    const h = await harness()
    const factory = await loudFactory(h)
    const saved = await h.api.templates.saveFromFactory(factory.id)
    const [file] = await readdir(join(h.dataDir, 'templates'))
    const text = await (await import('node:fs/promises')).readFile(join(h.dataDir, 'templates', file!), 'utf8')
    expect(text).not.toContain('secret-project')
    for (const key of ['trustCommands', 'allowUserSkills', 'schedule', 'budget', 'pinned', 'projectPath']) expect(text).not.toContain(key)
    expect(saved.context).toMatchObject({ include: ['src'] })
  })

  it('creates an untrusted, unscheduled factory from it, with fresh identity', async () => {
    const h = await harness()
    const factory = await loudFactory(h)
    const saved = await h.api.templates.saveFromFactory(factory.id)
    const made = await h.api.factories.createFromTemplate(saved.id, 'Copy of mine', await testProject(h.api))
    expect(made.id).not.toBe(factory.id)
    expect(made).toMatchObject({ name: 'Copy of mine', templateId: saved.id, pinned: false })
    expect(made.trustCommands).toBeFalsy()
    expect(made.schedule).toBeUndefined()
    expect(made.budget).toBeUndefined()
    expect(made.context.projectPath).not.toBe('/home/someone/secret-project')
    expect(made.steps.map((s) => s.title)).toEqual(factory.steps.map((s) => s.title))
  })

  it('drops step providers that no longer exist when the template is used', async () => {
    const h = await harness()
    const base = await h.api.factories.createFromTemplate('feature', undefined, await testProject(h.api))
    const first = base.steps[0]!
    const factory = await h.api.factories.save({ ...base, steps: [{ ...first, providerId: 'gone', model: 'x' }, ...base.steps.slice(1)] })
    const saved = await h.api.templates.saveFromFactory(factory.id)
    const made = await h.api.factories.createFromTemplate(saved.id, undefined, await testProject(h.api))
    expect(made.steps[0]?.providerId).toBeUndefined()
    expect(made.steps[0]?.model).toBeUndefined()
  })

  it('edits and deletes only the templates you saved', async () => {
    const h = await harness()
    const factory = await loudFactory(h)
    const saved = await h.api.templates.saveFromFactory(factory.id)
    const edited = await h.api.templates.update(saved.id, { name: 'Renamed', category: 'quality' })
    expect(edited).toMatchObject({ name: 'Renamed', category: 'quality' })
    await expect(h.api.templates.update('feature', { name: 'Hijack' })).rejects.toThrow(/not found/i)
    await expect(h.api.templates.update(saved.id, { name: '   ' })).rejects.toThrow(/not valid/i)

    await h.api.templates.delete(saved.id)
    expect((await h.api.templates.list()).some((t) => t.id === saved.id)).toBe(false)
    await expect(h.api.factories.createFromTemplate(saved.id, undefined, await testProject(h.api))).rejects.toThrow(/not found/i)
    // The factory it came from, and ones made from it earlier, are untouched.
    expect(await h.api.factories.get(factory.id)).not.toBeNull()
  })

  it('rejects ids that could leave the templates folder and skips unreadable files', async () => {
    const h = await harness()
    await expect(h.api.templates.update('../factories/x', { name: 'x' })).rejects.toThrow(/invalid/i)
    await expect(h.api.factories.createFromTemplate('../../x', undefined, await testProject(h.api))).rejects.toThrow()
    await h.api.templates.list()
    await writeFile(join(h.dataDir, 'templates', 'broken.json'), '{ not json')
    expect((await h.api.templates.list()).length).toBe(TEMPLATES.length)
  })

  it('rejects hostile details from the UI', async () => {
    const h = await harness()
    const factory = await loudFactory(h)
    await expect(h.api.templates.saveFromFactory(factory.id, { category: 'nope' } as never)).rejects.toThrow(/not valid/i)
    await expect(h.api.templates.saveFromFactory(factory.id, { name: 'x'.repeat(200) })).rejects.toThrow(/not valid/i)
    await expect(h.api.templates.saveFromFactory('missing')).rejects.toThrow(/not found/i)
  })

  it('never carries a switch that lets credential files into a prompt', () => {
    const now = Date.now()
    const template = customTemplateFromFactory(
      {
        id: 'f', name: 'F', description: '', inputHint: '', createdAt: now, updatedAt: now, pinned: false,
        context: { include: [], exclude: [], disabledDefaults: ['.env', 'vendor/'], maxBytes: 60_000, includeTree: true },
        steps: []
      },
      {},
      now
    )
    expect(template.context?.disabledDefaults).toEqual(['vendor/'])
  })

  it('keeps command steps as literal text', () => {
    const now = Date.now()
    const template = customTemplateFromFactory(
      {
        id: 'f', name: 'F', description: '', inputHint: '', createdAt: now, updatedAt: now, pinned: false,
        context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true },
        steps: [{ id: 'c', title: 'Run', kind: 'command', prompt: '', command: 'npm test', system: '', gate: 'none', remember: false, disabled: false }]
      },
      {},
      now
    )
    expect(template.steps[0]?.command).toBe('npm test')
  })
})
