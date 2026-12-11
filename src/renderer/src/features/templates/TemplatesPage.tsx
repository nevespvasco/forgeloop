import { useEffect, useMemo, useState } from 'react'
import type { FactoryTemplate, Project, TemplateCategory } from '@shared/domain'
import { projectsForTemplate } from '@shared/project-helpers'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Card, CardHeader } from '@/components/Card'
import { Menu } from '@/components/Menu'
import { MetaRow } from '@/components/MetaRow'
import { Select, Segmented } from '@/components/Fields'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Link } from '@/components/Link'
import { PageHeader } from '@/components/PageHeader'
import { SearchInput } from '@/components/SearchInput'
import { SectionHeading } from '@/components/SectionHeading'
import { Skeleton, SkeletonCards } from '@/components/Skeleton'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { ResultCount, Toolbar } from '@/components/Toolbar'
import { navigate } from '@/lib/router'
import { pluralize } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { countAllSteps } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { useTree } from '@/state/tree'
import { CATEGORY_LABEL, CATEGORY_ORDER } from './categories'
import { TemplateDetailsDialog } from './TemplateDetailsDialog'
import { TemplatePreview } from './TemplatePreview'
import { byCategory, defaultTab, groupTemplates, type TemplateTab } from './templateGroups'
import { useTemplateActions } from './useTemplateActions'
import './templates.css'

function TemplateCard({ template, projectId, onChanged }: { template: FactoryTemplate; projectId: string; onChanged(): void }) {
  const projects = useCatalog((s) => s.projects.data)
  const linked = projectsForTemplate(projects.filter((p) => p.archivedAt === undefined), template.id)
  const [previewing, setPreviewing] = useState(false)
  const [editing, setEditing] = useState(false)
  const { busy, use, restore, remove } = useTemplateActions(template, projectId, onChanged)
  return (
    <Card as="li" interactive className="template-card">
      <CardHeader
        as="h3"
        title={
          // The whole card opens the preview: this button's ::after covers it, the menu and Use button sit above.
          <button type="button" className="template-card__open" onClick={() => setPreviewing(true)} aria-label={`Preview template ${template.name}`}>{template.name}</button>
        }
        actions={
          <Menu
            iconOnly
            size="sm"
            align="end"
            label={`Actions for template ${template.name}`}
            items={[
              { id: 'edit', label: 'Edit template…', icon: 'edit', onSelect: () => navigate({ page: 'templates', id: template.id }) },
              ...(template.custom ? [{ id: 'details', label: 'Rename or recategorise…', icon: 'edit' as const, onSelect: () => setEditing(true) }] : []),
              ...(template.replaces ? [{ id: 'restore', label: 'Restore original…', icon: 'refresh' as const, danger: true, separated: true, onSelect: () => void restore() }] : []),
              ...(template.custom && !template.replaces ? [{ id: 'delete', label: 'Delete…', icon: 'trash' as const, danger: true, separated: true, onSelect: () => void remove() }] : [])
            ]}
          />
        }
      />
      <p className="template-card__description">{template.description || <span className="faint">No description</span>}</p>
      <div className="template-card__footer">
        <MetaRow
          items={[
            <Badge key="category">{CATEGORY_LABEL[template.category]}</Badge>,
            template.replaces && <Badge key="edited" tone="info" title="Your edited version of a built-in template">Edited</Badge>,
            pluralize(countAllSteps(template.steps), 'step')
          ]}
        />
        <span className="spacer" />
        <Button size="sm" variant="primary" loading={busy} disabled={!projectId} data-nav-item onClick={() => void use()} aria-label={`Use template ${template.name}`}>
          Use template
        </Button>
      </div>
      <TemplatePreview template={template} projectId={projectId} linkedProjects={linked} open={previewing} onClose={() => setPreviewing(false)} onRename={() => setEditing(true)} onChanged={onChanged} />
      {template.custom ? (
        <TemplateDetailsDialog
          open={editing}
          title="Edit template"
          description="Only the card changes. Factories already made from this template are not touched."
          confirmLabel="Save"
          initial={{ name: template.name, description: template.description, category: template.category }}
          onSubmit={async (details) => {
            await api.templates.update(template.id, details)
            onChanged()
          }}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </Card>
  )
}

/** The project worked on last: where a new factory goes unless the user picks another. */
const mostRecent = (projects: readonly Project[]): Project | undefined => projects.reduce<Project | undefined>((best, p) => (!best || p.updatedAt > best.updatedAt ? p : best), undefined)

function Grid({ items, projectId, onChanged }: { items: readonly FactoryTemplate[]; projectId: string; onChanged(): void }) {
  return <ul className="card-grid">{items.map((t) => <TemplateCard key={t.id} template={t} projectId={projectId} onChanged={onChanged} />)}</ul>
}

export function TemplatesPage() {
  useDocumentTitle('Templates · Forgeloop')
  const { data, error, loading, reload } = useAsync(() => api.templates.list(), [])
  const allProjects = useCatalog((s) => s.projects.data)
  const projects = useMemo(() => allProjects.filter((p) => p.archivedAt === undefined), [allProjects])
  // From the sidebar's "New from template…" on a project: open with that project chosen.
  const [projectId, setProjectId] = useState(() => {
    const wanted = useTree.getState().templatesProjectId
    if (wanted) useTree.getState().setTemplatesProject(null)
    return wanted ?? mostRecent(projects)?.id ?? ''
  })
  const projectsState = useCatalog((s) => s.projects.state)
  // Projects may arrive after the page opened: pick the most recently changed one then, so "Use template" is not stuck disabled.
  useEffect(() => {
    const recent = mostRecent(projects)
    if (projectId === '' && recent) setProjectId(recent.id)
  }, [projectId, projects])
  const project = projects.find((p) => p.id === projectId)

  const [query, setQuery] = useState('')
  const filtering = query.trim() !== ''
  const groups = useMemo(() => groupTemplates(data ?? [], project, query), [data, project, query])
  // The tab opens on the best group, until the user picks one. Choosing another project starts over.
  const [picked, setPicked] = useState<TemplateTab | null>(null)
  useEffect(() => setPicked(null), [projectId])
  const unfiltered = useMemo(() => groupTemplates(data ?? [], project, ''), [data, project])
  const wanted = picked ?? defaultTab(unfiltered, project !== undefined)
  const tab: TemplateTab = wanted === 'project' && !project ? 'builtin' : wanted
  const [category, setCategory] = useState<'all' | TemplateCategory>('all')

  const tabs: TabItem<TemplateTab>[] = [
    ...(project ? [{ id: 'project' as const, label: `For ${project.name}`, badge: groups.project.length }] : []),
    { id: 'mine', label: 'Yours', badge: groups.mine.length },
    { id: 'builtin', label: 'Built-in', badge: groups.builtin.length }
  ]
  const shown = groups[tab]
  const total = unfiltered[tab].length
  const elsewhere = tabs.find((t) => t.id !== tab && (t.badge ?? 0) > 0)

  const body = (() => {
    if (shown.length === 0 && filtering) {
      return (
        <EmptyState compact icon="search" title="No matching templates here" description={elsewhere ? `${elsewhere.badge} in “${elsewhere.label}” match “${query.trim()}”.` : `Nothing matches “${query.trim()}”.`}>
          {elsewhere ? <Button onClick={() => setPicked(elsewhere.id)}>Show {elsewhere.label}</Button> : null}
          <Button variant="ghost" onClick={() => setQuery('')}>Clear search</Button>
        </EmptyState>
      )
    }
    if (tab === 'project') {
      return shown.length === 0 ? (
        <EmptyState compact icon="grid" title="No templates linked to this project yet" description="Every template works in every project. Link the ones you reach for most and they show up here.">
          {project ? <Button onClick={() => navigate({ page: 'projects', id: project.id })}>Choose on the project</Button> : null}
          <Button variant="ghost" onClick={() => setPicked('builtin')}>Browse built-in</Button>
        </EmptyState>
      ) : (
        <Grid items={shown} projectId={projectId} onChanged={reload} />
      )
    }
    if (tab === 'mine') {
      return shown.length === 0 ? (
        <EmptyState compact icon="grid" title="Nothing saved yet" description="Open a factory’s actions menu and choose Save as template… to reuse its steps later.">
          <Button onClick={() => setPicked('builtin')}>Browse built-in</Button>
        </EmptyState>
      ) : (
        <Grid items={shown} projectId={projectId} onChanged={reload} />
      )
    }
    const inCategory = category === 'all' ? shown : shown.filter((t) => t.category === category)
    return (
      <>
        <Segmented<'all' | TemplateCategory>
          size="sm"
          label="Category"
          value={category}
          onChange={setCategory}
          options={[{ value: 'all', label: 'All' }, ...CATEGORY_ORDER.map((c) => ({ value: c, label: CATEGORY_LABEL[c] }))]}
        />
        {inCategory.length === 0 ? (
          <EmptyState compact icon="grid" title={`No ${CATEGORY_LABEL[category as TemplateCategory]?.toLowerCase()} templates${filtering ? ' match' : ''}.`} />
        ) : category === 'all' ? (
          byCategory(inCategory).map((g) => (
            <section key={g.category} className="template-group" aria-labelledby={`tpl-${g.category}`}>
              <SectionHeading as="h2" size="overline" id={`tpl-${g.category}`} count={g.items.length}>{CATEGORY_LABEL[g.category]}</SectionHeading>
              <Grid items={g.items} projectId={projectId} onChanged={reload} />
            </section>
          ))
        ) : (
          <Grid items={inCategory} projectId={projectId} onChanged={reload} />
        )}
      </>
    )
  })()

  const projectPicker =
    projects.length === 0 && projectsState !== 'ready' && projectsState !== 'error' ? (
      <Skeleton width="14rem" height={32} />
    ) : projects.length === 0 ? null : (
      <label className="template-project">
        <span className="template-project__label">Create in</span>
        <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Create factories in project">
          {projects.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </Select>
      </label>
    )

  return (
    <div className="page">
      <PageHeader title="Templates" subtitle="Ready-made workflows. Using one creates your own editable copy." actions={projectPicker} />
      <div className="page__inner">
        {projects.length === 0 && projectsState === 'ready' ? (
          <div role="status">
            <EmptyState compact icon="folder" title="Add a project first" description="Every factory belongs to one.">
              <Link to={{ page: 'projects' }} className="btn btn--secondary btn--md">Go to Projects</Link>
            </EmptyState>
          </div>
        ) : null}
        {error ? (
          <ErrorState title="Could not load templates" message={error} onRetry={reload} />
        ) : loading && !data ? (
          <SkeletonCards label="Loading templates" />
        ) : !data || data.length === 0 ? (
          <EmptyState icon="grid" title="No templates available" description="Build a factory from scratch instead." />
        ) : (
          <>
            <Toolbar end={<ResultCount count={shown.length} total={total} noun="template" />}>
              <SearchInput aria-label="Search templates" placeholder="Search templates" value={query} onChange={setQuery} hotkey data-search-input />
            </Toolbar>
            <Tabs<TemplateTab> label="Template groups" tabs={tabs} value={tab} onChange={setPicked} idPrefix="tpl" />
            <div className="template-panel" {...tabPanelProps('tpl', tab)}>{body}</div>
          </>
        )}
      </div>
    </div>
  )
}
