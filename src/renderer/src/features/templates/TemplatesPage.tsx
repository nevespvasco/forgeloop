import { useEffect, useMemo, useState } from 'react'
import type { FactoryTemplate, TemplateCategory } from '@shared/domain'
import { projectsForTemplate } from '@shared/project-helpers'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { Menu } from '@/components/Menu'
import { Select, Segmented } from '@/components/Fields'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { PageHeader } from '@/components/PageHeader'
import { Skeleton, SkeletonCards } from '@/components/Skeleton'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { navigate } from '@/lib/router'
import { pluralize } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { templateSkillHints } from '@/lib/templateSkills'
import { addProjectFromFolder } from '@/features/projects/projectActions'
import { useCatalog } from '@/state/catalog'
import { useTree } from '@/state/tree'
import { CATEGORY_LABEL, CATEGORY_ORDER } from './categories'
import { TemplatePreview } from './TemplatePreview'
import { byCategory, defaultTab, groupTemplates, type TemplateTab } from './templateGroups'
import { useTemplateActions } from './useTemplateActions'
import './templates.css'
import { CardHeader, SearchField } from 'aifactory-ui'
import { Card } from '@/components/Card'
import { Kbd } from '@/components/Kbd'

function TemplateCard({ template, projectId, onChanged }: { template: FactoryTemplate; projectId: string; onChanged(): void }) {
  const projects = useCatalog((s) => s.projects.data)
  const linked = projectsForTemplate(projects.filter((p) => p.archivedAt === undefined), template.id)
  const [previewing, setPreviewing] = useState(false)
  const { busy, use, restore, remove } = useTemplateActions(template, projectId, onChanged)
  // A template that suggests skills asks about them first, in its details.
  const asksSkills = templateSkillHints(template).length > 0
  return (
    <Card as="li" className="template-card">
      <CardHeader
        title={
          // The whole card opens the details: this button's ::after covers it, the menu and the buttons sit above.
          <button type="button" className="template-card__open" onClick={() => setPreviewing(true)} aria-label={`Details of ${template.name}`}>{template.name}</button>
        }
        action={
          <span className="template-card__menu">
            <Menu
              iconOnly
              size="sm"
              align="end"
              label={`Actions for template ${template.name}`}
              items={[
                { id: 'edit', label: 'Edit…', icon: 'edit', onSelect: () => navigate({ page: 'templates', id: template.id }) },
                ...(template.replaces ? [{ id: 'restore', label: 'Restore original…', icon: 'refresh' as const, danger: true, separated: true, onSelect: () => void restore() }] : []),
                ...(template.custom && !template.replaces ? [{ id: 'delete', label: 'Delete…', icon: 'trash' as const, danger: true, separated: true, onSelect: () => void remove() }] : [])
              ]}
            />
          </span>
        }
      />
      {template.description ? <p className="template-card__description">{template.description}</p> : null}
      <div className="template-card__footer">
        <span className="template-card__meta">
          {pluralize(template.outline.length, 'step')}
          {template.replaces ? <Badge tone="info" title="Your edited version of a built-in template">Edited</Badge> : null}
        </span>
        <span className="template-card__buttons">
          <Button size="sm" variant="ghost" onClick={() => setPreviewing(true)}>Details</Button>
          <Button size="sm" loading={busy} disabled={!projectId} data-nav-item onClick={() => (asksSkills ? setPreviewing(true) : void use())} aria-label={`Use template ${template.name}`}>
            Use template
          </Button>
        </span>
      </div>
      <TemplatePreview template={template} projectId={projectId} linkedProjects={linked} open={previewing} onClose={() => setPreviewing(false)} onChanged={onChanged} />
    </Card>
  )
}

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
    return wanted ?? projects[0]?.id ?? ''
  })
  const projectsState = useCatalog((s) => s.projects.state)
  // Projects may arrive after the page opened: pick the first one then, so "Use template" is not stuck disabled.
  useEffect(() => {
    if (projectId === '' && projects[0]) setProjectId(projects[0].id)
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
        <EmptyState compact icon="grid" title="No templates linked to this project yet" description="Link the ones you use most and they show up here.">
          {project ? <Button onClick={() => navigate({ page: 'projects', id: project.id, tab: 'settings' })}>Open the project</Button> : null}
          <Button variant="ghost" onClick={() => setPicked('builtin')}>Browse built-in</Button>
        </EmptyState>
      ) : (
        <Grid items={shown} projectId={projectId} onChanged={reload} />
      )
    }
    if (tab === 'mine') {
      return shown.length === 0 ? (
        <EmptyState compact icon="grid" title="Nothing saved yet" description="Open a factory’s ⋯ menu and choose “Save as template…” to reuse its steps.">
          <Button onClick={() => navigate({ page: 'factories' })}>Open factories</Button>
          <Button variant="ghost" onClick={() => setPicked('builtin')}>Browse built-in</Button>
        </EmptyState>
      ) : (
        <Grid items={shown} projectId={projectId} onChanged={reload} />
      )
    }
    const inCategory = category === 'all' ? shown : shown.filter((t) => t.category === category)
    return (
      <>
        <div className="template-category">
          <Segmented<'all' | TemplateCategory>
            size="sm"
            label="Category"
            value={category}
            onChange={setCategory}
            options={[{ value: 'all', label: 'All' }, ...CATEGORY_ORDER.map((c) => ({ value: c, label: CATEGORY_LABEL[c] }))]}
          />
        </div>
        {inCategory.length === 0 ? (
          <p className="muted template-empty">No {CATEGORY_LABEL[category as TemplateCategory]?.toLowerCase()} templates{filtering ? ' match' : ''}.</p>
        ) : (
          <Grid items={byCategory(inCategory).flatMap((g) => g.items)} projectId={projectId} onChanged={reload} />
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
      <PageHeader title="Templates" subtitle="Using one makes a factory of your own that you can change." actions={projectPicker} />
      <div className="page__inner">
        {projects.length === 0 && projectsState === 'ready' ? (
          <Callout tone="info" role="status" title="Add a project to use a template">
            <p>Every factory belongs to a project: the folder it works in.</p>
            <Button size="sm" onClick={() => void addProjectFromFolder()}>Add a project…</Button>
          </Callout>
        ) : null}
        {error ? (
          <ErrorState title="Could not load templates" message={error} onRetry={reload} />
        ) : loading && !data ? (
          <SkeletonCards label="Loading templates" />
        ) : !data || data.length === 0 ? (
          <EmptyState icon="grid" title="No templates available" description="Make a factory of your own instead.">
            <Button onClick={() => navigate({ page: 'factories' })}>Open factories</Button>
          </EmptyState>
        ) : (
          <>
            <div className="toolbar">
              <SearchField aria-label="Search templates" placeholder="Search templates" value={query} onValueChange={setQuery} hint={<Kbd shortcut="/" />} data-search-input />
              <span className="muted" aria-live="polite">{filtering ? `${shown.length} of ${pluralize(total, 'template')}` : pluralize(total, 'template')}</span>
            </div>
            <Tabs<TemplateTab> label="Template groups" tabs={tabs} value={tab} onChange={setPicked} idPrefix="tpl" />
            <div className="template-panel" {...tabPanelProps('tpl', tab)}>{body}</div>
          </>
        )}
      </div>
    </div>
  )
}
