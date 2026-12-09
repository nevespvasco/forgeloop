import type { Project } from '@shared/domain'
import { applyFactoryDefaults } from '@shared/factory-defaults-helpers'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { confirmWithChoice } from '@/state/confirm'
import { useCatalog } from '@/state/catalog'
import { askFactoryIdentity } from '@/state/identity'
import { toast } from '@/state/toasts'
import { pickProjectFolder, runsChoice } from '@/features/factories/factoryActions'
import { blankFactory, openFactory } from '@/features/factories/newFactory'

/** Chooses a folder and saves it as a project (the one that already has that folder, if any). Resolves the project, or null. */
export async function addProjectFromFolder(path?: string): Promise<Project | null> {
  const folder = path ?? (await pickProjectFolder())
  if (!folder) return null
  try {
    const project = await api.projects.createFromFolder(folder)
    useCatalog.getState().upsertProject(project)
    return project
  } catch (error) {
    toast.error('Could not add the project', errorMessage(error))
    return null
  }
}

/** A blank factory inside a project. The project decides the folder, the files and where a run works, so those defaults are left out. */
export async function newFactoryInProject(project: Project): Promise<void> {
  const identity = await askFactoryIdentity({}, { projectId: project.id })
  if (!identity) return
  try {
    const defaults = useCatalog.getState().settings.data?.factoryDefaults
    const base = { ...blankFactory(identity), projectId: project.id }
    const factory = applyFactoryDefaults(base, defaults ? { ...defaults, context: undefined, workspace: undefined } : undefined, useCatalog.getState().settings.data?.savedPresets)
    openFactory(await api.factories.save(factory), 'task')
  } catch (error) {
    toast.error('Could not create factory', errorMessage(error))
  }
}

/** A factory made from a template, inside a project. */
export async function newFactoryFromTemplateInProject(templateId: string, project: Project): Promise<void> {
  const template = (await api.templates.list().catch(() => [])).find((t) => t.id === templateId)
  const identity = await askFactoryIdentity({ name: template?.name, description: template?.description }, { projectId: project.id })
  if (!identity) return
  try {
    const made = await api.factories.createFromTemplate(templateId, identity.name, project.id)
    openFactory(identity.description === made.description ? made : await api.factories.save({ ...made, description: identity.description }), 'task')
  } catch (error) {
    toast.error('Could not create factory', errorMessage(error))
  }
}

/**
 * Deletes the project and every factory in it. The box "also delete their runs" is ticked: untick it and the runs stay in
 * History, archived (ADR-0044). The folder itself is never touched.
 */
export async function deleteProject(project: Project, using: number): Promise<boolean> {
  const runs = await api.runs
    .list({ projectId: project.id, archived: 'include', limit: 100_000 })
    .then((all) => all.length)
    .catch(() => undefined)
  const factories = using === 1 ? '1 factory' : `${using} factories`
  const runsLabel = runs === undefined ? 'Its runs' : `${runs.toLocaleString()} ${runs === 1 ? 'run' : 'runs'}`
  const choice = runsChoice(runs, 'its')
  const { ok, checked } = await confirmWithChoice({
    title: `Delete “${project.name}”?`,
    message: `${using > 0 ? `The project and its ${factories} are removed.` : 'The project is removed.'} The folder itself is not touched.${runs === undefined ? ` ${choice.note}` : ''}`,
    confirmLabel: 'Delete project',
    danger: true,
    ...(choice.checkbox ? { checkbox: choice.checkbox } : {})
  })
  if (!ok) return false
  try {
    await api.projects.delete(project.id, { runs: checked ? 'delete' : 'archive' })
    useCatalog.getState().removeProject(project.id)
    void useCatalog.getState().loadFactories()
    toast.success('Project deleted', choice.checkbox ? (checked ? `${runsLabel} deleted` : `${runsLabel} kept in History, archived`) : project.name)
    return true
  } catch (error) {
    toast.error('Could not delete', errorMessage(error))
    return false
  }
}

/** Hides a project and its factories from the sidebar, or brings them back. Runs stay in History. */
export async function archiveProject(project: Project, archived: boolean): Promise<boolean> {
  try {
    useCatalog.getState().upsertProject(await api.projects.archive(project.id, archived))
    void useCatalog.getState().loadFactories()
    toast.success(archived ? 'Project archived' : 'Project restored', archived ? 'Its factories are archived with it.' : project.name)
    return true
  } catch (error) {
    toast.error(archived ? 'Could not archive' : 'Could not restore', errorMessage(error))
    return false
  }
}
