import type { Project } from '@shared/domain'
import type { MenuItem } from '@/components/Menu'
import { cleanUpRuns } from '@/features/factories/factoryActions'
import { navigate, parseHash } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { useTree } from '@/state/tree'
import { archiveProject, deleteProject, newFactoryInProject } from './projectActions'

/** Leaves the page of the project, or of one of its factories, once the project is gone. `inside` is read before it goes. */
function leaveIfInside(projectId: string, inside: ReadonlySet<string>, gone: 'archived' | 'deleted'): void {
  const route = parseHash(window.location.hash)
  if (route.page === 'factory' && inside.has(route.id)) navigate({ page: 'factories' })
  if (route.page === 'projects' && route.id === projectId && gone === 'deleted') navigate({ page: 'projects' })
}

/** Everything that can be done to a project from a list or from its own page: one order, one set of words (ADR-0177). */
export function projectMenuItems(project: Project): MenuItem[] {
  const factories = useCatalog.getState().factories.data.filter((f) => f.projectId === project.id)
  const inside = new Set(factories.map((f) => f.id))
  const archived = project.archivedAt !== undefined
  return [
    { id: 'new', label: 'New factory', icon: 'plus', disabled: archived, onSelect: () => void newFactoryInProject(project) },
    {
      id: 'template',
      label: 'New factory from a template…',
      icon: 'grid',
      disabled: archived,
      onSelect: () => {
        useTree.getState().setTemplatesProject(project.id)
        navigate({ page: 'templates' })
      }
    },
    { id: 'runs', label: 'Clean up runs…', icon: 'history', separated: true, onSelect: () => cleanUpRuns({ projectId: project.id }) },
    {
      id: 'archive',
      label: archived ? 'Restore' : 'Archive',
      icon: 'archive',
      separated: true,
      onSelect: () => void archiveProject(project, !archived).then((done) => (done && !archived ? leaveIfInside(project.id, inside, 'archived') : undefined))
    },
    {
      id: 'delete',
      label: 'Delete…',
      icon: 'trash',
      danger: true,
      separated: true,
      onSelect: () => void deleteProject(project, factories.length).then((gone) => (gone ? leaveIfInside(project.id, inside, 'deleted') : undefined))
    }
  ]
}
