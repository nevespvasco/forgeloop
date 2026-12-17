import { applyFactoryDefaults } from '@shared/factory-defaults-helpers'
import { isFactoryNameTaken, uniqueFactoryName } from '@shared/domain-helpers'
import { FactorySchema, newId, type Factory, type FactoryTemplate, type Project } from '@shared/domain'
import { toStoredFactory } from '@shared/project-helpers'
import { AppError } from './errors'
import { importFactory, scrubStepProviders, stripAfterOpenAutoFix } from './portability'
import type { FactoryStore, ProjectStore, ProviderStore, SettingsStore, TemplateStore } from './store/stores'
import { TEMPLATES } from './templates'
import { viewCustomTemplate } from './templates/custom'

export interface FactoryCatalogDeps {
  factories: FactoryStore
  projects: ProjectStore
  providers: ProviderStore
  templates: TemplateStore
  settings: SettingsStore
  /** A stored factory as it runs and shows: the project's folder and settings applied (ADR-0043). */
  effective(factory: Factory): Promise<Factory>
}

/**
 * Where factories are made, copied, imported, renamed and archived, and the rules that hold for all of those:
 * every factory belongs to one project from its first save and never moves (ADR-0046), and a name is unique within
 * its project (ADR-0047). Callers get the factory as it shows (`effective`); the stored form never leaves here.
 */
export interface FactoryCatalog {
  /** The saved project with this id, or an `invalid` error asking the user to choose one. */
  requireProject(projectId: string | undefined): Promise<Project>
  save(factory: Factory): Promise<Factory>
  /** Sets or clears `archivedAt` on a stored factory (no check for active runs: the caller does that). */
  setArchived(factory: Factory, archived: boolean): Promise<Factory>
  archive(id: string, archived: boolean): Promise<Factory>
  /** A copy in the same project, or in `projectId`: the only way a factory changes project. */
  duplicate(id: string, projectId?: string): Promise<Factory>
  /**
   * Imports a workflow file's text into a project, untrusted (see `toImported`). Given a project id, the project is
   * checked first; given a function, the text is parsed first so a bad file creates nothing.
   */
  importText(text: string, project: string | (() => Promise<Project>)): Promise<Factory>
  createFromTemplate(templateId: string, name: string | undefined, projectId: string | undefined): Promise<Factory>
}

export function createFactoryCatalog(deps: FactoryCatalogDeps): FactoryCatalog {
  const { factories, projects, providers, templates, settings, effective } = deps

  const requireProject = async (projectId: string | undefined): Promise<Project> => {
    const project = projectId ? await projects.get(projectId) : null
    if (!project) throw new AppError('Choose a project for this factory.', 'invalid')
    return project
  }

  /** A factory placed in a project: the project decides the folder and the files, whatever the template chose (ADR-0046). */
  const inProject = (factory: Factory, projectId: string): Factory => ({ ...factory, projectId })

  /** A new factory made by the app (a copy, a template, an import) never clashes: its name gets a suffix when the project has it (ADR-0047). */
  const withFreeName = async (factory: Factory): Promise<Factory> => ({
    ...factory,
    name: uniqueFactoryName(factory.name, await factories.list(), factory.projectId, factory.id)
  })

  /** Places a factory made by the app in a project under a free name and stores it. */
  const place = async (factory: Factory, projectId: string): Promise<Factory> =>
    effective(await factories.save(toStoredFactory(await withFreeName(inProject(factory, projectId)))))

  const setArchived = async (factory: Factory, archived: boolean): Promise<Factory> => {
    const next: Factory = { ...factory, updatedAt: Date.now() }
    if (archived) next.archivedAt = Date.now()
    else delete next.archivedAt
    return factories.save(next)
  }

  const fromTemplate = (
    template: FactoryTemplate,
    name?: string,
    extra: { skills?: Factory['skills']; known?: ReadonlySet<string> } = {}
  ): Factory => {
    const now = Date.now()
    // A provider chosen for a kind or tier may have been removed since the template was saved.
    const keepKnown = <T extends Record<string, { providerId?: string | undefined; model?: string | undefined } | undefined>>(map: T | undefined): T | undefined => {
      if (!map) return undefined
      const entries = Object.entries(map).filter(([, choice]) => !choice?.providerId || !extra.known || extra.known.has(choice.providerId))
      return entries.length > 0 ? (Object.fromEntries(entries) as T) : undefined
    }
    return FactorySchema.parse({
      id: newId('fac'),
      name: name ?? template.name,
      description: template.description,
      templateId: template.id,
      templateVersion: template.version ?? 1,
      inputHint: template.inputHint,
      context: template.context,
      steps: stripAfterOpenAutoFix(scrubStepProviders(structuredClone(template.steps), extra.known)),
      ...(template.roles?.length ? { roles: scrubStepProviders(structuredClone(template.roles), extra.known) } : {}),
      skills: extra.skills,
      modelStrategy: template.modelStrategy,
      modelPreset: template.modelPreset,
      tierModels: keepKnown(template.tierModels),
      createdAt: now,
      updatedAt: now
    })
  }

  const importParsed = async (text: string): Promise<Factory> => {
    const known = new Set((await providers.list()).map((p) => p.id))
    return importFactory(text, { knownProviderIds: known, keepAutonomy: (await settings.get()).acceptImportedAutonomy })
  }

  return {
    requireProject,
    setArchived,

    async save(factory) {
      const existing = await factories.get(factory.id)
      // A factory belongs to a project from its first save, and never moves (ADR-0046): moving is a copy.
      const project = await requireProject(factory.projectId)
      if (existing?.projectId && existing.projectId !== project.id) throw new AppError('A factory stays in its project. Copy it to use it in another one.', 'invalid')
      // Names are unique within a project. A factory that already has a clashing name keeps it until it is renamed (ADR-0047).
      const name = factory.name.trim()
      if (name === '') throw new AppError('A factory needs a name.', 'invalid')
      if (name !== existing?.name && isFactoryNameTaken(name, await factories.list(), project.id, factory.id)) {
        throw new AppError(`A factory named "${name}" already exists in this project.`, 'invalid')
      }
      const stored = await factories.save(toStoredFactory({ ...factory, name, projectId: project.id, createdAt: existing?.createdAt ?? factory.createdAt, updatedAt: Date.now() }))
      return effective(stored)
    },

    async archive(id, archived) {
      const stored = await factories.get(id)
      if (!stored) throw new AppError('Factory not found.', 'not-found')
      return effective(await setArchived(stored, archived))
    },

    async duplicate(id, projectId) {
      const source = await factories.get(id)
      if (!source) throw new AppError('Factory not found.', 'not-found')
      // Omitted means the same project; a copy into another project is the only way a factory changes project (ADR-0046).
      const target = await requireProject(projectId ?? source.projectId)
      const now = Date.now()
      const base: Factory = { ...structuredClone(source), id: newId('fac'), name: `${source.name} (copy)`, pinned: false, createdAt: now, updatedAt: now }
      delete base.archivedAt
      return place(base, target.id)
    },

    async importText(text, project) {
      if (typeof project === 'string') {
        const found = await requireProject(project)
        return place(await importParsed(text), found.id)
      }
      const parsed = await importParsed(text)
      return place(parsed, (await project()).id)
    },

    async createFromTemplate(templateId, name, projectId) {
      // What the user chose to start new factories with fills what the template leaves open (ADR-0042).
      const current = await settings.get()
      const all = current.factoryDefaults
      const project = await requireProject(projectId)
      // The project decides the files and where a run works, so the app-wide defaults for those do not apply in it.
      const defaults = all ? { ...all, context: undefined, workspace: undefined } : all
      const create = (factory: Factory): Promise<Factory> => place(applyFactoryDefaults(factory, defaults, current.savedPresets), project.id)
      // A shipped template the user edited is replaced by their copy (ADR-0045).
      const replacement = (await templates.list()).find((t) => t.replaces === templateId)
      const shipped = replacement ? undefined : TEMPLATES.find((t) => t.id === templateId)
      if (shipped) return create(fromTemplate(shipped, name))
      const mine = replacement ?? (await templates.get(templateId))
      if (!mine) throw new AppError('Template not found.', 'not-found')
      // A provider chosen on a step may have been removed since the template was saved.
      const known = new Set((await providers.list()).map((p) => p.id))
      return create(fromTemplate(viewCustomTemplate(mine), name, { skills: mine.skills, known }))
    }
  }
}
