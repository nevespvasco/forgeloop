import { useMemo, useState } from 'react'
import { SearchField } from 'aifactory-ui'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Kbd } from '@/components/Kbd'
import { Menu } from '@/components/Menu'
import { PageHeader } from '@/components/PageHeader'
import { Row, Rows } from '@/components/Rows'
import { SkeletonBlock } from '@/components/Skeleton'
import { ArchivedButton } from '@/features/shell/ArchivedButton'
import { pluralize } from '@/lib/format'
import { useDocumentTitle } from '@/lib/hooks'
import { navigate, PROJECT_TABS, type ProjectTab } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { addProjectFromFolder } from './projectActions'
import { projectMenuItems } from './projectMenu'
import { MissingProject, ProjectWorkspace } from './ProjectWorkspace'
import './projects.css'

/** The projects, one line each; a project's own page when the address names one. */
export function ProjectsPage({ id, tab }: { id?: string; tab?: ProjectTab }) {
  const slice = useCatalog((s) => s.projects)
  const factories = useCatalog((s) => s.factories.data)
  const loadProjects = useCatalog((s) => s.loadProjects)
  // Archived projects are restored or deleted from Archived, in the header.
  const projects = useMemo(() => slice.data.filter((p) => p.archivedAt === undefined), [slice.data])
  const [query, setQuery] = useState('')
  const counts = useMemo(() => {
    const map = new Map<string, number>()
    for (const f of factories) if (f.projectId && f.archivedAt === undefined) map.set(f.projectId, (map.get(f.projectId) ?? 0) + 1)
    return map
  }, [factories])
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return needle ? projects.filter((p) => `${p.name} ${p.path}`.toLowerCase().includes(needle)) : projects
  }, [projects, query])
  const selected = id ? projects.find((p) => p.id === id) : undefined
  useDocumentTitle('Projects · Forgeloop')

  const add = async (): Promise<void> => {
    const project = await addProjectFromFolder()
    if (project) navigate({ page: 'projects', id: project.id })
  }

  if (id) {
    if (selected) return <ProjectWorkspace key={selected.id} project={selected} tab={tab && PROJECT_TABS.includes(tab) ? tab : 'factories'} />
    if (slice.state === 'ready') return <MissingProject />
    return (
      <div className="page">
        <PageHeader title="Project" parent={{ label: 'Projects', to: { page: 'projects' } }} />
        {slice.state === 'error' ? (
          <ErrorState title="Could not load projects" message={slice.error ?? 'Unknown error'} onRetry={() => void loadProjects()} />
        ) : (
          <div className="page__body"><SkeletonBlock rows={6} label="Loading project" /></div>
        )}
      </div>
    )
  }

  return (
    <div className="page">
      <PageHeader
        title="Projects"
        {...(projects.length > 0 ? { count: filtered.length } : {})}
        actions={
          <>
            {projects.length > 0 ? <SearchField wrapperClassName="project-search" aria-label="Search projects" placeholder="Search projects" value={query} onValueChange={setQuery} hint={<Kbd shortcut="/" />} data-search-input /> : null}
            <ArchivedButton />
            {projects.length > 0 ? <Button variant="primary" icon="plus" onClick={() => void add()}>Add project…</Button> : null}
          </>
        }
      />
      {slice.state === 'error' ? (
        <ErrorState title="Could not load projects" message={slice.error ?? 'Unknown error'} onRetry={() => void loadProjects()} />
      ) : slice.state !== 'ready' && projects.length === 0 ? (
        <div className="page__body"><SkeletonBlock rows={6} label="Loading projects" /></div>
      ) : projects.length === 0 ? (
        <EmptyState icon="folder" title="No projects yet" description="Add the folder you work in. Factories are made inside a project.">
          <Button variant="primary" icon="plus" onClick={() => void add()}>Add project…</Button>
        </EmptyState>
      ) : filtered.length === 0 ? (
        <EmptyState compact icon="search" title="No matching projects" description={`Nothing matches “${query}”.`}>
          <Button onClick={() => setQuery('')}>Clear search</Button>
        </EmptyState>
      ) : (
        <div className="page__body page__body--flush">
          <Rows label="Projects">
            {filtered.map((p) => (
              <Row
                key={p.id}
                to={{ page: 'projects', id: p.id }}
                icon={<Icon name="folder" size={16} />}
                title={p.name}
                sub={p.path}
                end={pluralize(counts.get(p.id) ?? 0, 'factory', 'factories')}
                actions={<Menu iconOnly size="sm" align="end" label={`Actions for ${p.name}`} items={projectMenuItems(p)} />}
              />
            ))}
          </Rows>
        </div>
      )}
    </div>
  )
}
