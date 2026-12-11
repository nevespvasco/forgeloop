import { CardFooter, CardHeader } from '@nevespvasco/dark-ui-kit'
import type { Project } from '@shared/domain'
import { Card } from '@/components/Card'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { Menu } from '@/components/Menu'
import { pluralize } from '@/lib/format'
import { navigate } from '@/lib/router'
import { cleanUpRuns } from '@/features/factories/factoryActions'
import { archiveProject, deleteProject, newFactoryInProject } from './projectActions'

/** A project in the list: its name opens it, its folder is the line under it, and the counts are the footer. */
export function ProjectCard({ project, factoryCount }: { project: Project; factoryCount: number }) {
  return (
    <Card as="li" className="factory-card">
      <CardHeader
        icon={<Icon name="folder" size={18} />}
        title={
          <Link to={{ page: 'projects', id: project.id }} className="factory-card__link" data-nav-item>
            {project.name}
          </Link>
        }
        description={<span title={project.path}>{project.path}</span>}
        action={
          <span className="factory-card__actions">
            <Menu
              iconOnly
              size="sm"
              align="end"
              label={`Actions for ${project.name}`}
              items={[
                { id: 'open', label: 'Open', icon: 'folder', onSelect: () => navigate({ page: 'projects', id: project.id }) },
                { id: 'new', label: 'New factory here', icon: 'plus', onSelect: () => void newFactoryInProject(project) },
                { id: 'runs', label: 'Clean up runs…', icon: 'history', onSelect: () => cleanUpRuns({ projectId: project.id }) },
                { id: 'archive', label: 'Archive', icon: 'archive', separated: true, onSelect: () => void archiveProject(project, true) },
                { id: 'delete', label: 'Delete…', icon: 'trash', danger: true, separated: true, onSelect: () => void deleteProject(project, factoryCount) }
              ]}
            />
          </span>
        }
      />
      <CardFooter>
        {pluralize(factoryCount, 'factory', 'factories')}
        {project.templateIds.length > 0 ? ` · ${pluralize(project.templateIds.length, 'template')}` : ''}
      </CardFooter>
    </Card>
  )
}
