import { useRef } from 'react'
import type { Project } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { navigate, parseHash } from '@/lib/router'
import { useBeforeNavigate, useCloseGuard } from '@/lib/useLeaveGuard'
import { useCatalog } from '@/state/catalog'
import { confirm, confirmWithChoice } from '@/state/confirm'
import { hotStore } from '@/state/hot'
import { toast } from '@/state/toasts'
import { appRunIssues } from '@shared/domain-helpers'

/** The fields a person changed and has not saved. Only these: whatever else changes in the stored project meanwhile is kept. */
export type ProjectEdits = Partial<Project>

interface ProjectDrafts {
  edits: Record<string, ProjectEdits>
  /** Set by a link to the Run app settings; the Settings tab scrolls there once. */
  showRunApp: boolean
}

export const useProjectDrafts = hotStore<ProjectDrafts>(import.meta.hot, 'project.drafts', () => ({ edits: {}, showRunApp: false }))

const NONE: ProjectEdits = {}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Drops the edits that say what is stored already, so typing a name back is not an unsaved change. */
export function changedOnly(project: Project, edits: ProjectEdits): ProjectEdits {
  return Object.fromEntries(Object.entries(edits).filter(([key, value]) => !same(value, project[key as keyof Project])))
}

function setEdits(project: Project, edits: ProjectEdits): void {
  useProjectDrafts.setState((s) => {
    const { [project.id]: _old, ...others } = s.edits
    const left = changedOnly(project, edits)
    return { edits: Object.keys(left).length > 0 ? { ...others, [project.id]: left } : others }
  })
}

const editsOf = (id: string): ProjectEdits => useProjectDrafts.getState().edits[id] ?? NONE
const stored = (id: string): Project | undefined => useCatalog.getState().projects.data.find((p) => p.id === id)

export function editProject(id: string, patch: ProjectEdits): void {
  const project = stored(id)
  if (project) setEdits(project, { ...editsOf(id), ...patch })
}

export function discardProjectEdits(id: string): void {
  const project = stored(id)
  if (project) setEdits(project, NONE)
}

/** Why the edits cannot be saved yet, in words to show beside the Save button. */
export function projectProblem(draft: Project): string | undefined {
  if (draft.name.trim() === '') return 'The project needs a name.'
  const app = draft.runApp ? Object.values(appRunIssues(draft.runApp))[0] : undefined
  return app ? `Run app: ${app}` : undefined
}

/** Saves the changed fields over the project as it is stored now. Resolves false when nothing was saved. */
export async function saveProjectEdits(id: string): Promise<boolean> {
  const project = stored(id)
  if (!project) return false
  const edits = editsOf(id)
  const next: Project = { ...project, ...edits }
  const problem = projectProblem(next)
  if (problem) {
    toast.error('Not saved yet', problem)
    return false
  }
  const using = useCatalog.getState().factories.data.filter((f) => f.projectId === id && f.archivedAt === undefined).length
  if (next.path !== project.path && using > 0) {
    const ok = await confirm({
      title: 'Move this project to another folder?',
      message: `${pluralize(using, 'factory', 'factories')} will work in ${next.path} from the next run on. No files are moved.`,
      confirmLabel: 'Change folder'
    })
    if (!ok) return false
  }
  try {
    const saved = await api.projects.save({ ...next, name: next.name.trim() })
    useCatalog.getState().upsertProject(saved)
    // What was typed while saving stays an unsaved change.
    setEdits(saved, Object.fromEntries(Object.entries(editsOf(id)).filter(([key, value]) => !same(value, edits[key as keyof Project]))))
    // Factories in the project see the new values: read them again.
    void useCatalog.getState().loadFactories()
    toast.success('Project saved', saved.name)
    return true
  } catch (error) {
    toast.error('Could not save the project', errorMessage(error))
    return false
  }
}

/** Opens the project's Settings on its Run app part. */
export function openRunAppSettings(projectId: string): void {
  useProjectDrafts.setState({ showRunApp: true })
  navigate({ page: 'projects', id: projectId, tab: 'settings' })
}

const onProjectPage = (hash: string, id: string): boolean => {
  const route = parseHash(hash)
  return route.page === 'projects' && route.id === id
}

/**
 * Asks before the page of a project with unsaved changes is left, whatever leads away (a link, the sidebar, the palette, closing the window).
 * Moving between the project's own tabs never asks.
 */
export function useProjectGuard(projectId: string): void {
  const asking = useRef(false)
  const dirty = useProjectDrafts((s) => s.edits[projectId] !== undefined)
  useCloseGuard(dirty, { title: 'Close without saving?', message: 'You changed this project and have not saved it.', confirmLabel: 'Discard changes' })
  useBeforeNavigate((target, stop) => {
    const project = stored(projectId)
    if (onProjectPage(target, projectId) || !project || project.archivedAt !== undefined || editsOf(projectId) === NONE) return
    if (!stop()) {
      // The browser does not let some Back presses be stopped. The changes are still here when the project is opened again.
      toast.warning(`“${project.name}” has unsaved changes`, 'Open the project again to save them.')
      return
    }
    if (asking.current) return
    asking.current = true
    void confirmWithChoice({
      title: `Save your changes to “${project.name}”?`,
      message: 'You changed this project and have not saved it.',
      confirmLabel: 'Save',
      alternateLabel: 'Discard changes'
    })
      .then(async (answer) => {
        if (answer.alternate) discardProjectEdits(projectId)
        else if (!answer.ok || !(await saveProjectEdits(projectId))) return
        window.location.hash = target
      })
      .finally(() => {
        asking.current = false
      })
  })
}
