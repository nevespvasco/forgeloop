import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import type { Factory, Project } from '@shared/domain'
import { Button, IconButton } from '@/components/Button'
import { Collapse } from '@/components/Collapse'
import { CountBadge } from '@/components/CountBadge'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { ContextMenu } from '@/components/ContextMenu'
import { Link } from '@/components/Link'
import { Menu, type MenuItem } from '@/components/Menu'
import { SkeletonBlock } from '@/components/Skeleton'
import { StatusDot } from '@/components/StatusLabel'
import { Tooltip } from '@/components/Tooltip'
import { archiveFactories, archiveFactory, cleanUpRuns as cleanUp, deleteFactories, deleteFactory, duplicateFactory, exportFactory, removeFactories, renameFactory, togglePin } from '@/features/factories/factoryActions'
import { addProjectFromFolder, archiveProject, deleteProject, newFactoryFromTemplateInProject, newFactoryInProject } from '@/features/projects/projectActions'
import { buildProjectTree, selectRange, toggleSelection, type TreeGroup } from '@/lib/projectTree'
import { navigate, parseHash, useRoute } from '@/lib/router'
import { useConfirmState } from '@/state/confirm'
import { useCatalog } from '@/state/catalog'
import { useLiveSummaries } from '@/state/runs'
import { useTree } from '@/state/tree'
import { useUi } from '@/state/ui'
import './shell.css'

/**
 * Cmd/Ctrl-click toggles one factory. Shift-click selects every factory between the one last clicked (or the open one) and this
 * one, inside their project only: a range never crosses into another project. Neither opens the factory.
 */
function pick(factoryId: string, event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }): boolean {
  if (!event.metaKey && !event.ctrlKey && !event.shiftKey) return false
  const { projects, factories } = useCatalog.getState()
  const { selected, anchor, setSelection } = useTree.getState()
  const groups = buildProjectTree(projects.data, factories.data).groups
  const group = groups.find((g) => g.factories.some((f) => f.id === factoryId))
  const ids = group?.factories.map((f) => f.id) ?? [factoryId]
  if (event.shiftKey) {
    const open = parseHash(window.location.hash)
    const from = anchor !== undefined && ids.includes(anchor) ? anchor : open.page === 'factory' && ids.includes(open.id) ? open.id : factoryId
    const range = selectRange(ids, from, factoryId)
    // The range is the selection, except what was picked in other projects, which a range never touches.
    const others = Object.keys(selected).filter((id) => !ids.includes(id))
    setSelection([...others, ...range], from)
  } else {
    setSelection(toggleSelection(new Set(Object.keys(selected)), ids, factoryId, { shift: false }), factoryId)
  }
  return true
}

function FactoryRow({ factory, running, current, level }: { factory: Factory; running: boolean; current: boolean; level: 1 | 2 }) {
  const route = useRoute()
  const setCopying = useTree((s) => s.setCopying)
  const picked = useTree((s) => s.selected[factory.id] === true)
  const leave = (gone: boolean): void => {
    if (gone && route.page === 'factory' && route.id === factory.id) navigate({ page: 'factories' })
  }
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)
  const closeMenu = useCallback(() => setMenuAt(null), [])
  const items: MenuItem[] = [
    { id: 'pin', label: factory.pinned ? 'Unpin' : 'Pin to top', icon: 'pin', onSelect: () => void togglePin(factory) },
    { id: 'rename', label: 'Rename…', icon: 'edit', onSelect: () => void renameFactory(factory) },
    { id: 'duplicate', label: 'Duplicate', icon: 'copy', onSelect: () => void duplicateFactory(factory.id) },
    { id: 'copy', label: 'Copy to project…', icon: 'folder', onSelect: () => setCopying(factory.id) },
    { id: 'export', label: 'Export to file…', icon: 'download', onSelect: () => void exportFactory(factory.id) },
    { id: 'runs', label: 'Clean up runs…', icon: 'history', onSelect: () => cleanUp({ factoryId: factory.id }) },
    { id: 'archive', label: 'Archive', icon: 'archive', separated: true, onSelect: () => void archiveFactory(factory, true).then(leave) },
    { id: 'delete', label: 'Delete…', icon: 'trash', danger: true, separated: true, onSelect: () => void deleteFactory(factory).then(leave) }
  ]
  // Right-clicking one of several selected factories acts on all of them; anywhere else it acts on the one clicked.
  const chosenNow = (): Factory[] => {
    const { selected } = useTree.getState()
    return useCatalog.getState().factories.data.filter((f) => selected[f.id])
  }
  const afterBulk = (done: string[]): void => {
    useTree.getState().clearSelection()
    if (route.page === 'factory' && done.includes(route.id)) navigate({ page: 'factories' })
  }
  const bulkItems = (chosen: Factory[]): MenuItem[] => [
    { id: 'archive', label: `Archive ${chosen.length} factories`, icon: 'archive', onSelect: () => void archiveFactories(chosen).then(afterBulk) },
    { id: 'delete', label: `Delete ${chosen.length} factories…`, icon: 'trash', danger: true, separated: true, onSelect: () => void deleteFactories(chosen).then((done) => (done.length > 0 ? afterBulk(done) : undefined)) }
  ]
  const several = picked && chosenNow().length > 1
  return (
    <li
      className={`ptree__item ptree__item--level${level}${picked ? ' is-selected' : ''}`}
      aria-selected={picked || undefined}
      onContextMenu={(event) => {
        event.preventDefault()
        setMenuAt({ x: event.clientX, y: event.clientY })
      }}
    >
      <Tooltip label={factory.name} side="right">
        <Link
          to={{ page: 'factory', id: factory.id, tab: 'task' }}
          className={`sidebar__link sidebar__link--factory${current ? ' is-active' : ''}`}
          aria-current={current ? 'page' : undefined}
          onClick={(event) => {
            if (pick(factory.id, event)) {
              event.preventDefault()
              return
            }
            // A plain click opens the factory and ends any selection.
            useTree.getState().clearSelection()
          }}
        >
          {picked ? <span className="sr-only">Selected. </span> : null}
          <span className="sidebar__link-label truncate">{factory.name}</span>
          {running ? <StatusDot tone="info" live label="Running" /> : null}
        </Link>
      </Tooltip>
      <span className="ptree__actions">
        <Menu iconOnly size="sm" align="end" label={`Actions for ${factory.name}`} items={items} />
      </span>
      <ContextMenu point={menuAt} onClose={closeMenu} label={several ? 'Actions for the selected factories' : `Actions for ${factory.name}`} items={several ? bulkItems(chosenNow()) : items} />
    </li>
  )
}

function ProjectRow({ group, runningIds, activeFactoryId, activeProjectId }: { group: TreeGroup; runningIds: ReadonlySet<string>; activeFactoryId: string | undefined; activeProjectId: string | undefined }) {
  const project: Project | null = group.project
  const open = useTree((s) => !s.collapsed[group.key])
  const toggle = useTree((s) => s.toggle)
  const setTemplatesProject = useTree((s) => s.setTemplatesProject)
  const route = useRoute()
  const listId = useId()
  const name = project?.name ?? 'Needs a project'
  const running = group.factories.some((f) => runningIds.has(f.id))

  const newItems: MenuItem[] = project
    ? [
        { id: 'blank', label: 'New factory', icon: 'plus', onSelect: () => void newFactoryInProject(project) },
        {
          id: 'template',
          label: 'From a template…',
          icon: 'grid',
          onSelect: () => {
            setTemplatesProject(project.id)
            navigate({ page: 'templates' })
          }
        }
      ]
    : []
  const items: MenuItem[] = project
    ? [
        { id: 'open', label: 'Open project', icon: 'folder', onSelect: () => navigate({ page: 'projects', id: project.id }) },
        { id: 'runs', label: 'Clean up runs…', icon: 'history', onSelect: () => cleanUp({ projectId: project.id }) },
        {
          id: 'archive',
          label: 'Archive',
          icon: 'archive',
          separated: true,
          onSelect: () =>
            void archiveProject(project, true).then((done) => {
              if (done && route.page === 'factory' && group.factories.some((f) => f.id === route.id)) navigate({ page: 'factories' })
            })
        },
        {
          id: 'delete',
          label: 'Delete…',
          icon: 'trash',
          danger: true,
          separated: true,
          onSelect: () =>
            void deleteProject(project, group.factories.length).then((gone) => {
              if (gone && ((route.page === 'projects' && route.id === project.id) || (route.page === 'factory' && group.factories.some((f) => f.id === route.id)))) navigate({ page: 'factories' })
            })
        }
      ]
    : []

  return (
    <li className="ptree__group">
      <div className={`ptree__project${project && activeProjectId === project.id ? ' is-active' : ''}`}>
        <button type="button" className="ptree__toggle" aria-expanded={open} aria-controls={listId} onClick={() => toggle(group.key)}>
          <Icon name="chevronRight" size={12} className="chevron-turn" />
          <span className="sr-only">{open ? `Fold ${name}` : `Unfold ${name}`}</span>
        </button>
        {project ? (
          <Tooltip label={project.path} side="right">
            <Link to={{ page: 'projects', id: project.id }} className="ptree__name">
              <Icon name="folder" size={14} />
              <span className="truncate">{name}</span>
              {!open && running ? <StatusDot tone="info" live label="Running inside" /> : null}
            </Link>
          </Tooltip>
        ) : (
          <span className="ptree__name ptree__name--plain">
            <Icon name="layers" size={14} />
            <span className="truncate">{name}</span>
          </span>
        )}
        {project ? (
          <span className="ptree__actions">
            <Menu iconOnly size="sm" align="end" icon="plus" label={`New factory in ${name}`} items={newItems} />
            <Menu iconOnly size="sm" align="end" label={`Actions for project ${name}`} items={items} />
          </span>
        ) : null}
      </div>
      <Collapse open={open} id={listId}>
        <ul className="ptree__children" aria-label={`Factories in ${name}`}>
          {group.factories.length === 0 ? (
            <li className="sidebar__hint ptree__empty">
              <EmptyState inline title="No factories yet.">
                {project ? <Button variant="link" onClick={() => void newFactoryInProject(project)}>New factory</Button> : null}
              </EmptyState>
            </li>
          ) : (
            group.factories.map((f) => <FactoryRow key={f.id} factory={f} level={2} running={runningIds.has(f.id)} current={activeFactoryId === f.id} />)
          )}
        </ul>
      </Collapse>
    </li>
  )
}

/** The sidebar's lower half: pinned factories, then each project with the factories inside it, then the ones in no project. */
export function ProjectTree() {
  const route = useRoute()
  const live = useLiveSummaries()
  const factories = useCatalog((s) => s.factories)
  const projects = useCatalog((s) => s.projects.data)
  const loadFactories = useCatalog((s) => s.loadFactories)
  const setNewFactoryOpen = useUi((s) => s.setNewFactoryOpen)
  const setArchivedOpen = useTree((s) => s.setArchivedOpen)
  const tree = useMemo(() => buildProjectTree(projects, factories.data), [projects, factories.data])
  const activeFactoryId = route.page === 'factory' ? route.id : undefined
  const activeProjectId = route.page === 'projects' ? route.id : undefined
  const runningIds = useMemo(
    () => new Set(Object.values(live).filter((l) => l.status === 'running' || l.status === 'awaiting-approval').map((l) => l.factoryId)),
    [live]
  )
  const archived = tree.archivedFactories + tree.archivedProjects
  const anySelected = useTree((s) => Object.keys(s.selected).length > 0)
  // Escape ends the selection; Delete asks whether to archive or delete what is selected.
  useEffect(() => {
    if (!anySelected) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') useTree.getState().clearSelection()
      if (event.key !== 'Delete' && event.key !== 'Backspace') return
      const target = event.target as HTMLElement | null
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return
      if (useConfirmState.getState().request !== null || document.querySelector('[role="dialog"], [role="menu"]')) return
      event.preventDefault()
      const { selected } = useTree.getState()
      const chosen = useCatalog.getState().factories.data.filter((f) => selected[f.id])
      const hash = parseHash(window.location.hash)
      void removeFactories(chosen).then((done) => {
        if (done.length === 0) return
        useTree.getState().clearSelection()
        if (hash.page === 'factory' && done.includes(hash.id)) navigate({ page: 'factories' })
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [anySelected])
  const empty = tree.groups.length === 0

  return (
    <section className="sidebar__lists" aria-labelledby="sb-projects">
      <div className="sidebar__heading-row">
        <h2 id="sb-projects" className="sidebar__heading">Projects</h2>
        <span className="ptree__head-actions">
          <IconButton icon="folder" size="sm" label="Add a project folder" onClick={() => void addProjectFromFolder()} />
          <IconButton icon="plus" size="sm" label="New factory" shortcut="mod+n" onClick={() => setNewFactoryOpen(true)} />
        </span>
      </div>

      {factories.state === 'error' && factories.data.length === 0 ? (
        <ErrorState compact title="Could not load your factories" message={factories.error ?? 'Something went wrong while reading them.'} onRetry={() => void loadFactories()} />
      ) : factories.state !== 'ready' && empty ? (
        <SkeletonBlock rows={3} label="Loading factories" />
      ) : empty ? (
        <div className="sidebar__hint">
          <EmptyState inline title="Add a project folder, or create a factory. Factories show up inside their project." />
        </div>
      ) : (
        <>
          {tree.pinned.length > 0 ? (
            <ul className="ptree__pinned" aria-label="Pinned factories">
              {tree.pinned.map((f) => <FactoryRow key={f.id} factory={f} level={1} running={runningIds.has(f.id)} current={activeFactoryId === f.id} />)}
            </ul>
          ) : null}
          <ul className="ptree" aria-label="Projects and their factories">
            {tree.groups.map((g) => (
              <ProjectRow key={g.key} group={g} runningIds={runningIds} activeFactoryId={activeFactoryId} activeProjectId={activeProjectId} />
            ))}
          </ul>
        </>
      )}

      <Button variant="ghost" size="sm" icon="archive" className="ptree__archived" onClick={() => setArchivedOpen(true)}>
        Archived
        <CountBadge count={archived} tone="neutral" label={`${archived} archived`} />
      </Button>
    </section>
  )
}
