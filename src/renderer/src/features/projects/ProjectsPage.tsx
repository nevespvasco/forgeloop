import { useMemo, useState } from 'react'
import type { Project } from '@shared/domain'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { Menu } from '@/components/Menu'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonCards } from '@/components/Skeleton'
import { pluralize } from '@/lib/format'
import { useDocumentTitle } from '@/lib/hooks'
import { navigate, PROJECT_TABS, type ProjectTab } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { cleanUpRuns } from '@/features/factories/factoryActions'
import { addProjectFromFolder } from './projectActions'
import { ProjectCard } from './ProjectCard'
import { MissingProject, ProjectWorkspace } from './ProjectWorkspace'
import '@/features/factories/list/list.css'
import './projects.css'
import { SearchField } from '@nevespvasco/dark-ui-kit'
import { Kbd } from '@/components/Kbd'

export function ProjectsPage({ id, tab }: { id?: string; tab?: ProjectTab }) {
  const slice = useCatalog((s) => s.projects)
  const factories = useCatalog((s) => s.factories.data)
  const loadProjects = useCatalog((s) => s.loadProjects)
  // Archived projects are restored or deleted from Archived in the sidebar.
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
    if (selected) return <ProjectWorkspace key={selected.id} project={selected} tab={tab && PROJECT_TABS.includes(tab) ? tab : 'overview'} />
    if (slice.state === 'ready') return <MissingProject />
    if (slice.state === 'error') {
      return (
        <div className="page"><div className="page__inner">
          <ErrorState title="Could not load projects" message={slice.error ?? 'Unknown error'} onRetry={() => void loadProjects()} />
        </div></div>
      )
    }
    return <div className="page"><div className="page__inner"><SkeletonCards label="Loading project" /></div></div>
  }

  return (
    <div className="page">
      <PageHeader
        title="Projects"
        subtitle="A folder with the settings that belong to it. Factories in a project use them, and can still change anything for themselves."
        actions={<Button variant="primary" icon="plus" onClick={() => void add()}>Add project…</Button>}
      />
      <div className="page__inner">
        {slice.state === 'error' ? (
          <ErrorState title="Could not load projects" message={slice.error ?? 'Unknown error'} onRetry={() => void loadProjects()} />
        ) : slice.state !== 'ready' && projects.length === 0 ? (
          <SkeletonCards label="Loading projects" />
        ) : projects.length === 0 ? (
          <EmptyState icon="folder" title="No projects yet" description="Add the folders you work in once, set what the model should see, and pick one when you create a factory.">
            <Button variant="primary" icon="plus" onClick={() => void add()}>Add project…</Button>
          </EmptyState>
        ) : (
          <>
            <div className="toolbar">
              <SearchField aria-label="Search projects" placeholder="Search projects" value={query} onValueChange={setQuery} hint={<Kbd shortcut="/" />} data-search-input />
              <span className="muted" aria-live="polite">{pluralize(filtered.length, 'project')}</span>
            </div>
            {filtered.length === 0 ? (
              <EmptyState compact icon="search" title="No matching projects" description={`Nothing matches “${query}”.`}>
                <Button onClick={() => setQuery('')}>Clear search</Button>
              </EmptyState>
            ) : (
              <ul className="card-grid factory-grid" aria-label="Projects">
                {filtered.map((p) => (
                  <ProjectCard key={p.id} project={p} factoryCount={counts.get(p.id) ?? 0} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  )
}
