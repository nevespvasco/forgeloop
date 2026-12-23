import { useEffect, useMemo, useState } from 'react'
import { SearchField } from 'aifactory-ui'
import type { FactoryTemplate } from '@shared/domain'
import { projectsForTemplate } from '@shared/project-helpers'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Kbd } from '@/components/Kbd'
import { PageHeader } from '@/components/PageHeader'
import { Row, Rows, RowsHeading } from '@/components/Rows'
import { Skeleton, SkeletonBlock } from '@/components/Skeleton'
import { SplitView } from '@/components/SplitView'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { addProjectFromFolder } from '@/features/projects/projectActions'
import { pluralize } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { useTree } from '@/state/tree'
import { CATEGORY_LABEL } from './categories'
import { byCategory, defaultTab, groupTemplates, type TemplateTab } from './templateGroups'
import { TemplatePreview } from './TemplatePreview'
import './templates.css'

/** The templates by category on the left, the chosen one on the right with what can be done with it. */
export function TemplatesPage() {
  useDocumentTitle('Templates · Forgeloop')
  const { data, error, loading, reload } = useAsync(() => api.templates.list(), [])
  const allProjects = useCatalog((s) => s.projects.data)
  const projects = useMemo(() => allProjects.filter((p) => p.archivedAt === undefined), [allProjects])
  // From "New factory from a template…" in a project's menu: open with that project chosen.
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
  // Undefined until a template is chosen: then the first one shown. Null after going back to the list.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined)
  const pickTab = (next: TemplateTab | null): void => {
    setPicked(next)
    setChosen(undefined)
  }
  useEffect(() => pickTab(null), [projectId])
  const unfiltered = useMemo(() => groupTemplates(data ?? [], project, ''), [data, project])
  const wanted = picked ?? defaultTab(unfiltered, project !== undefined)
  const tab: TemplateTab = wanted === 'project' && !project ? 'builtin' : wanted

  const tabs: TabItem<TemplateTab>[] = [
    ...(project ? [{ id: 'project' as const, label: `For ${project.name}`, badge: groups.project.length }] : []),
    { id: 'mine', label: 'Yours', badge: groups.mine.length },
    { id: 'builtin', label: 'Built-in', badge: groups.builtin.length }
  ]
  const shown = groups[tab]
  const elsewhere = tabs.find((t) => t.id !== tab && (t.badge ?? 0) > 0)

  // The order the rows are in: a project's own order, or by category.
  const sections = tab === 'project' ? [{ title: undefined, items: shown }] : byCategory(shown).map((g) => ({ title: CATEGORY_LABEL[g.category], items: g.items }))
  const selected: FactoryTemplate | undefined = chosen === null ? undefined : (shown.find((t) => t.id === chosen) ?? sections[0]?.items[0])

  const nothing = (() => {
    if (shown.length > 0) return null
    if (filtering) {
      return (
        <EmptyState compact icon="search" title="No matching templates here" description={elsewhere ? `${elsewhere.badge} in “${elsewhere.label}” match “${query.trim()}”.` : `Nothing matches “${query.trim()}”.`}>
          {elsewhere ? <Button onClick={() => pickTab(elsewhere.id)}>Show {elsewhere.label}</Button> : null}
          <Button variant="ghost" onClick={() => setQuery('')}>Clear search</Button>
        </EmptyState>
      )
    }
    if (tab === 'project') {
      return (
        <EmptyState compact icon="grid" title="No templates linked to this project yet" description="Link the ones you use most and they show up here.">
          {project ? <Button onClick={() => navigate({ page: 'projects', id: project.id, tab: 'settings' })}>Open the project</Button> : null}
          <Button variant="ghost" onClick={() => pickTab('builtin')}>Browse built-in</Button>
        </EmptyState>
      )
    }
    return (
      <EmptyState compact icon="grid" title="Nothing saved yet" description="Open a factory’s ⋯ menu and choose “Save as template…” to reuse its steps.">
        <Button onClick={() => navigate({ page: 'factories' })}>Open factories</Button>
        <Button variant="ghost" onClick={() => pickTab('builtin')}>Browse built-in</Button>
      </EmptyState>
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

  const row = (t: FactoryTemplate) => (
    <Row
      key={t.id}
      selected={t.id === selected?.id}
      onSelect={() => setChosen(t.id)}
      icon={<Icon name="grid" size={16} />}
      title={t.name}
      sub={t.description}
      end={<>{t.replaces ? <span>Edited</span> : null}<span>{pluralize(t.outline.length, 'step')}</span></>}
    />
  )
  const ready = data !== undefined && data.length > 0

  return (
    <div className="page">
      <PageHeader
        title="Templates"
        actions={
          <>
            {ready ? <SearchField wrapperClassName="template-search" aria-label="Search templates" placeholder="Search templates" value={query} onValueChange={setQuery} hint={<Kbd shortcut="/" />} data-search-input /> : null}
            {projectPicker}
          </>
        }
      >
        {ready ? <Tabs<TemplateTab> label="Template groups" tabs={tabs} value={tab} onChange={pickTab} idPrefix="tpl" /> : null}
      </PageHeader>
      {projects.length === 0 && projectsState === 'ready' ? (
        <div className="page__bar">
          <Callout tone="info" role="status" title="Add a project to use a template" action={<Button size="sm" onClick={() => void addProjectFromFolder()}>Add a project…</Button>}>
            Every factory belongs to a project: the folder it works in.
          </Callout>
        </div>
      ) : null}
      {error ? (
        <ErrorState title="Could not load templates" message={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="page__body"><SkeletonBlock rows={8} label="Loading templates" /></div>
      ) : !ready ? (
        <EmptyState icon="grid" title="No templates available" description="Make a factory of your own instead.">
          <Button onClick={() => navigate({ page: 'factories' })}>Open factories</Button>
        </EmptyState>
      ) : (
        <SplitView
          name="templates"
          detailLabel="Selected template"
          initial={46}
          // A template nobody chose is shown under the list where only one pane fits, not instead of it.
          {...(chosen && selected?.id === chosen ? { onBack: () => setChosen(null) } : {})}
          detail={
            selected ? (
              <TemplatePreview
                key={selected.id}
                template={selected}
                projectId={projectId}
                linkedProjects={projectsForTemplate(projects, selected.id)}
                onChanged={reload}
              />
            ) : null
          }
        >
          <div className="pane__scroll" {...tabPanelProps('tpl', tab)}>
            {nothing ??
              sections.map((section) => (
                <section key={section.title ?? 'all'} aria-label={section.title ?? 'Templates'}>
                  {section.title ? <RowsHeading count={section.items.length}>{section.title}</RowsHeading> : null}
                  <Rows label={section.title ?? 'Templates'}>{section.items.map(row)}</Rows>
                </section>
              ))}
          </div>
        </SplitView>
      )}
    </div>
  )
}
