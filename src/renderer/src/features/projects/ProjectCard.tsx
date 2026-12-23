import type { Project } from '@shared/domain'
import { Card } from '@/components/Card'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { Menu } from '@/components/Menu'
import { pluralize } from '@/lib/format'
import { projectMenuItems } from './projectMenu'

/** A project in the list: its name opens it, with its folder and how many factories it has. */
export function ProjectCard({ project, factoryCount }: { project: Project; factoryCount: number }) {
  return (
    <Card as="li" className="factory-card">
      <div className="factory-card__head">
        <Icon name="folder" size={16} />
        <h3 className="factory-card__title">
          <Link to={{ page: 'projects', id: project.id }} className="factory-card__link truncate" data-nav-item>{project.name}</Link>
        </h3>
        <span className="factory-card__actions">
          <Menu iconOnly size="sm" align="end" label={`Actions for ${project.name}`} items={projectMenuItems(project)} />
        </span>
      </div>
      <p className="factory-card__description project-card__path" title={project.path}>{project.path}</p>
      <div className="factory-card__foot">
        <span className="factory-card__project">{pluralize(factoryCount, 'factory', 'factories')}</span>
      </div>
    </Card>
  )
}
