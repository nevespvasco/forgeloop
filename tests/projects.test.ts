import { describe, expect, it } from 'vitest'
import { FactorySchema, ProjectSchema, type Factory, type Project } from '../src/shared/domain'
import { projectTemplatesFirst, projectsForTemplate, resolveFactory, toStoredFactory } from '../src/shared/project-helpers'
import { exportFactory, importFactory } from '../src/core/portability'
import { customTemplateFromFactory } from '../src/core/templates/custom'
import { STANDARD_EXCLUDE } from '../src/shared/context-defaults'
import { harness } from './service-harness'

const project = (patch: Partial<Project> = {}): Project =>
  ProjectSchema.parse({
    id: 'prj1',
    name: 'Shop',
    path: '/work/shop',
    context: { include: ['src'], exclude: ['dist'], maxBytes: 20_000, includeTree: false, disabledDefaults: ['*.lock'] },
    workspace: { mode: 'branch', branchPattern: 'forge/{run}' },
    createdAt: 1,
    updatedAt: 1,
    ...patch
  })

const factory = (patch: Partial<Factory> = {}): Factory =>
  FactorySchema.parse({ id: 'f1', name: 'Fix', steps: [], createdAt: 1, updatedAt: 1, projectId: 'prj1', ...patch })

describe('resolveFactory', () => {
  it('gives a factory in a project the project folder and settings', () => {
    const f = resolveFactory(factory(), project())
    expect(f.context.projectPath).toBe('/work/shop')
    expect(f.context.include).toEqual(['src'])
    expect(f.context.exclude).toEqual(['dist'])
    expect(f.context.maxBytes).toBe(20_000)
    expect(f.context.includeTree).toBe(false)
    expect(f.context.disabledDefaults).toEqual(['*.lock'])
    expect(f.workspace).toEqual({ mode: 'branch', branchPattern: 'forge/{run}' })
  })

  it('has no workspace when neither the project nor the factory chose one', () => {
    expect(resolveFactory(factory(), project({ workspace: undefined })).workspace).toBeUndefined()
  })

  it('leaves a factory without a project, or whose project is gone, as it is', () => {
    const alone = factory({ projectId: undefined })
    expect(resolveFactory(alone, project())).toBe(alone)
    const orphan = factory()
    expect(resolveFactory(orphan, null)).toBe(orphan)
  })

  it('never changes the project', () => {
    const p = project()
    const before = JSON.stringify(p)
    resolveFactory(factory(), p)
    toStoredFactory({ ...resolveFactory(factory(), p), context: { ...resolveFactory(factory(), p).context, include: ['x'] } })
    expect(JSON.stringify(p)).toBe(before)
  })
})

describe('stored form', () => {
  it('drops everything the project provides', () => {
    const p = project()
    const stored = toStoredFactory(resolveFactory(factory(), p))
    expect(stored.context.projectPath).toBeUndefined()
    expect(stored.context.include).toEqual([])
    expect(stored.context.exclude).toEqual([])
    expect(stored.context.maxBytes).toBe(60_000)
    expect(stored.context.includeTree).toBe(true)
    expect(stored.context.disabledDefaults).toBeUndefined()
    expect(stored.workspace).toBeUndefined()
  })

  it('ignores a change made to a project field on the factory', () => {
    const p = project()
    const shown = resolveFactory(factory(), p)
    const edited = { ...shown, context: { ...shown.context, include: ['sneaky'] }, workspace: { mode: 'worktree' as const } }
    expect(resolveFactory(toStoredFactory(edited), p)).toEqual(shown)
  })

  it('round-trips: store then resolve gives what was shown', () => {
    const p = project()
    const shown = resolveFactory(factory({ task: 'do it' }), p)
    expect(resolveFactory(toStoredFactory(shown), p)).toEqual(shown)
  })
})

describe('export, import and templates', () => {
  it('export carries the values but neither the folder nor the link', () => {
    const p = project()
    const effective = resolveFactory(factory({ task: 'do it' }), p)
    const out = JSON.parse(exportFactory(effective)).factory
    expect(out.projectId).toBeUndefined()
    expect(out.context.projectPath).toBeUndefined()
    expect(out.context.include).toEqual(['src'])
    expect(out.context.exclude).toEqual(['dist'])
  })

  it('import never arrives linked to a project', () => {
    const text = JSON.stringify({ format: 'forgeloop.workflow', schemaVersion: 1, exportedAt: 1, factory: { ...factory(), projectOverrides: ['context.include'] } })
    const imported = importFactory(text)
    expect(imported.projectId).toBeUndefined()
    expect(imported).not.toHaveProperty('projectOverrides')
  })

  it('a template keeps neither the project nor the task', () => {
    const tpl = customTemplateFromFactory(resolveFactory(factory({ task: 'secret task' }), project()))
    expect(JSON.stringify(tpl)).not.toContain('secret task')
    expect(JSON.stringify(tpl)).not.toContain('/work/shop')
    expect(tpl.context?.exclude).toEqual(['dist'])
  })
})

describe('templates and projects', () => {
  const tpls = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  it('puts the project templates first, in the project order', () => {
    expect(projectTemplatesFirst(tpls, project({ templateIds: ['c', 'a'] })).map((t) => t.id)).toEqual(['c', 'a', 'b'])
  })
  it('keeps every template available', () => {
    expect(projectTemplatesFirst(tpls, project({ templateIds: ['zzz'] })).map((t) => t.id)).toEqual(['a', 'b', 'c'])
    expect(projectTemplatesFirst(tpls, null)).toHaveLength(3)
  })
  it('lists the projects that name a template', () => {
    const ps = [project({ id: 'p1', templateIds: ['a'] }), project({ id: 'p2', templateIds: ['a', 'b'] }), project({ id: 'p3' })]
    expect(projectsForTemplate(ps, 'a').map((p) => p.id)).toEqual(['p1', 'p2'])
    expect(projectsForTemplate(ps, 'b').map((p) => p.id)).toEqual(['p2'])
  })
})

describe('projects in core', () => {
  it('creates a project from a folder once, with the name given, and refuses a relative path', async () => {
    const h = await harness()
    const a = await h.api.projects.createFromFolder('/work/shop')
    const b = await h.api.projects.createFromFolder('/work/shop')
    expect(b.id).toBe(a.id)
    expect(a.name).toBe('shop')
    await expect(h.api.projects.createFromFolder('shop')).rejects.toThrow(/full path/)
    expect((await h.api.settings.get()).recentProjects?.[0]?.path).toBe('/work/shop')
    expect((await h.api.projects.createFromFolder('/work/named', ' Billing ')).name).toBe('Billing')
  })

  it('starts a new project with the standard files excluded', async () => {
    const h = await harness()
    const p = await h.api.projects.createFromFolder('/work/shop')
    expect(p.context.exclude).toEqual([...STANDARD_EXCLUDE])
  })

  it('shows a factory the project settings, and a later project change reaches it', async () => {
    const h = await harness()
    const p = await h.api.projects.createFromFolder('/work/shop')
    const made = await h.api.factories.createFromTemplate('pr-description', undefined, p.id)
    expect(made.projectId).toBe(p.id)
    expect(made.context.projectPath).toBe('/work/shop')
    await h.api.projects.save({ ...p, context: { ...p.context, exclude: ['build'] } })
    const again = await h.api.factories.get(made.id)
    expect(again?.context.exclude).toEqual(expect.arrayContaining(['build']))
    expect((await h.api.projects.factoriesUsing(p.id)).map((f) => f.id)).toEqual([made.id])
  })

  it('a factory has no settings of its own for the project fields: the project decides, whatever is saved', async () => {
    const h = await harness()
    const p = await h.api.projects.createFromFolder('/work/shop')
    const made = await h.api.factories.createFromTemplate('pr-description', undefined, p.id)
    const saved = await h.api.factories.save({ ...made, context: { ...made.context, maxBytes: 7000 }, workspace: { mode: 'worktree' } })
    expect(saved.context.maxBytes).toBe(60_000)
    expect(saved.workspace).toBeUndefined()
    await h.api.projects.save({ ...p, context: { ...p.context, maxBytes: 9000 } })
    expect((await h.api.factories.get(made.id))?.context.maxBytes).toBe(9000)
  })

  it('never moves a factory to another project: only a copy goes there', async () => {
    const h = await harness()
    const a = await h.api.projects.createFromFolder('/work/shop')
    const b = await h.api.projects.createFromFolder('/work/other')
    const made = await h.api.factories.createFromTemplate('pr-description', undefined, a.id)
    await expect(h.api.factories.save({ ...made, projectId: b.id })).rejects.toThrow(/stays in its project/)
    const copy = await h.api.factories.duplicate(made.id, b.id)
    expect(copy.projectId).toBe(b.id)
    expect(copy.context.projectPath).toBe('/work/other')
    expect((await h.api.factories.get(made.id))?.projectId).toBe(a.id)
  })

  it('refuses a factory without a project, even one that carries a folder', async () => {
    const h = await harness()
    const made = await h.api.factories.createFromTemplate('pr-description', undefined, (await h.api.projects.createFromFolder('/work/shop')).id)
    const { projectId: _id, ...loose } = FactorySchema.parse({ ...made, id: 'loose', projectId: undefined, context: { projectPath: '/work/loose' } })
    await expect(h.api.factories.save(loose as Factory)).rejects.toThrow(/Choose a project/)
    expect(await h.api.projects.list()).toHaveLength(1)
    const none = FactorySchema.parse({ id: 'none', name: 'None', createdAt: 1, updatedAt: 1 })
    await expect(h.api.factories.save(none)).rejects.toThrow(/Choose a project/)
  })

  it('deletes its factories with it (ADR-0044) and leaves factories in other projects alone', async () => {
    const h = await harness()
    const p = await h.api.projects.createFromFolder('/work/shop')
    const other = await h.api.projects.createFromFolder('/work/other')
    const made = await h.api.factories.createFromTemplate('pr-description', undefined, p.id)
    const kept = await h.api.factories.createFromTemplate('pr-description', undefined, other.id)
    await h.api.projects.delete(p.id)
    expect(await h.api.factories.get(made.id)).toBeNull()
    expect((await h.api.factories.get(kept.id))?.projectId).toBe(other.id)
  })

  it('refuses a factory that names a project that does not exist', async () => {
    const h = await harness()
    const made = await h.api.factories.createFromTemplate('pr-description', undefined, (await h.api.projects.createFromFolder('/work/shop')).id)
    await expect(h.api.factories.save({ ...made, projectId: 'nope' })).rejects.toThrow(/Choose a project/)
    await expect(h.api.factories.createFromTemplate('pr-description', undefined, 'nope')).rejects.toThrow(/Choose a project/)
    await expect(h.api.factories.createFromTemplate('pr-description', undefined, '')).rejects.toThrow(/Choose a project/)
  })

  it('does not apply the app-wide file and workspace defaults inside a project', async () => {
    const h = await harness()
    await h.api.settings.set({ factoryDefaults: { workspace: { mode: 'worktree' }, context: { exclude: ['x'] }, budget: { maxCostUsd: 3 } } })
    const p = await h.api.projects.createFromFolder('/work/shop')
    const made = await h.api.factories.createFromTemplate('pr-description', undefined, p.id)
    expect(made.workspace).toBeUndefined()
    expect(made.context.exclude).not.toContain('x')
    expect(made.budget?.maxCostUsd).toBe(3)
  })

  it('a duplicate stays in the same project', async () => {
    const h = await harness()
    const p = await h.api.projects.createFromFolder('/work/shop')
    const made = await h.api.factories.createFromTemplate('pr-description', undefined, p.id)
    const copy = await h.api.factories.duplicate(made.id)
    expect(copy.projectId).toBe(p.id)
    expect(copy.context.projectPath).toBe('/work/shop')
  })
})
