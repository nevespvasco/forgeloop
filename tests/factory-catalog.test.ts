import { describe, expect, it } from 'vitest'
import { FactorySchema, ProjectSchema, newId, type Factory, type Project } from '../src/shared/domain'
import { resolveFactory } from '../src/shared/project-helpers'
import { createFactoryCatalog } from '../src/core/factory-catalog'
import { exportFactory } from '../src/core/portability'
import { FactoryStore, ProjectStore, ProviderStore, SettingsStore, TemplateStore } from '../src/core/store/stores'
import { tempDir } from './helpers'

async function setup() {
  const dir = await tempDir('aif-catalog-')
  const factories = new FactoryStore(`${dir}/factories`)
  const projects = new ProjectStore(`${dir}/projects`)
  const providers = new ProviderStore(`${dir}/providers.json`)
  const templates = new TemplateStore(`${dir}/templates`)
  const settings = new SettingsStore(`${dir}/settings.json`)
  const effective = async (f: Factory) => (f.projectId ? resolveFactory(f, await projects.get(f.projectId)) : f)
  const catalog = createFactoryCatalog({ factories, projects, providers, templates, settings, effective })
  const project = async (name: string): Promise<Project> => {
    const now = Date.now()
    return projects.save(ProjectSchema.parse({ id: newId('prj'), name, path: `/tmp/${name}`, createdAt: now, updatedAt: now }))
  }
  const blank = (name: string, projectId?: string): Factory => FactorySchema.parse({ id: newId('fac'), name, projectId, createdAt: 1, updatedAt: 1 })
  return { catalog, factories, project, blank }
}

describe('FactoryCatalog', () => {
  it('saves into a project, trims the name and keeps the first creation time', async () => {
    const { catalog, project, blank } = await setup()
    const p = await project('a')
    const first = await catalog.save({ ...blank('  Build  ', p.id), createdAt: 5 })
    expect(first).toMatchObject({ name: 'Build', projectId: p.id, createdAt: 5 })
    const again = await catalog.save({ ...first, description: 'x', createdAt: 99 })
    expect(again.createdAt).toBe(5)
  })

  it('refuses a factory with no project, an empty name, a clashing name or a move to another project', async () => {
    const { catalog, project, blank } = await setup()
    const a = await project('a')
    const b = await project('b')
    await expect(catalog.save(blank('x'))).rejects.toThrow('Choose a project')
    await expect(catalog.save(blank('   ', a.id))).rejects.toThrow('needs a name')
    const made = await catalog.save(blank('One', a.id))
    await expect(catalog.save(blank('One', a.id))).rejects.toThrow('already exists')
    await expect(catalog.save({ ...made, projectId: b.id })).rejects.toThrow('stays in its project')
  })

  it('archives with a time and restores', async () => {
    const { catalog, project, blank } = await setup()
    const made = await catalog.save(blank('One', (await project('a')).id))
    expect((await catalog.archive(made.id, true)).archivedAt).toEqual(expect.any(Number))
    expect((await catalog.archive(made.id, false)).archivedAt).toBeUndefined()
    await expect(catalog.archive('nope', true)).rejects.toThrow('not found')
  })

  it('duplicates into the same or another project with a free name and no pin or archive', async () => {
    const { catalog, project, blank } = await setup()
    const a = await project('a')
    const b = await project('b')
    const made = await catalog.save({ ...blank('One', a.id), pinned: true })
    const copy = await catalog.duplicate(made.id)
    expect(copy).toMatchObject({ name: 'One (copy)', projectId: a.id, pinned: false })
    expect(copy.id).not.toBe(made.id)
    expect((await catalog.duplicate(made.id, b.id)).projectId).toBe(b.id)
    expect((await catalog.duplicate(made.id)).name).not.toBe(copy.name)
  })

  it('imports text through one pipeline: untrusted, in the project, with a free name', async () => {
    const { catalog, project, blank } = await setup()
    const a = await project('a')
    const text = exportFactory({ ...blank('Shared'), trustCommands: true })
    const one = await catalog.importText(text, a.id)
    const two = await catalog.importText(text, a.id)
    expect(one).toMatchObject({ name: 'Shared', projectId: a.id, trustCommands: false })
    expect(two.name).not.toBe(one.name)
    await expect(catalog.importText(text, 'missing')).rejects.toThrow('Choose a project')
  })

  it('parses before it creates the project when the project is given as a function', async () => {
    const { catalog } = await setup()
    let asked = false
    await expect(
      catalog.importText('not json', async () => {
        asked = true
        throw new Error('should not be reached')
      })
    ).rejects.toThrow('not valid JSON')
    expect(asked).toBe(false)
  })

  it('makes a factory from a shipped template inside a project', async () => {
    const { catalog, project } = await setup()
    const a = await project('a')
    const made = await catalog.createFromTemplate('feature', 'From template', a.id)
    expect(made).toMatchObject({ name: 'From template', templateId: 'feature', projectId: a.id })
    expect(made.steps.length).toBeGreaterThan(0)
    await expect(catalog.createFromTemplate('does-not-exist', undefined, a.id)).rejects.toThrow('Template not found')
  })
})
