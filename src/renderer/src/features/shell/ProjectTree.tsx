import { useEffect, useId, useMemo, useState } from 'react'
import type { Factory, Project } from '@shared/domain'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { ContextMenu } from '@/components/ContextMenu'
import { Link } from '@/components/Link'
import { Menu, type MenuItem } from '@/components/Menu'
import { archiveFactories, deleteFactories, removeFactories } from '@/features/factories/factoryActions'
import { useFactoryMenu } from '@/features/factories/useFactoryMenu'
import { addProjectFromFolder, newFactoryInProject } from '@/features/projects/projectActions'
import { projectMenuItems } from '@/features/projects/projectMenu'
import { buildProjectTree, selectRange, toggleSelection, type TreeGroup } from '@/lib/projectTree'
import { navigate, parseHash, useRoute } from '@/lib/router'
import { useConfirmState } from '@/state/confirm'
import { useCatalog } from '@/state/catalog'
import { useLiveSummaries } from '@/state/runs'
import { useTree } from '@/state/tree'
import { Collapse } from 'aifactory-ui'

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
  const picked = useTree((s) => s.selected[factory.id] === true)
  // The right-click menu opens without redrawing the row, so the row follows the selection itself: the menu acts on
  // what is chosen now, not on what was chosen when the row last drew.
  const selected = useTree((s) => s.selected)
  const everyFactory = useCatalog((s) => s.factories.data)
  const { items, dialog } = useFactoryMenu(factory)
  // Right-clicking one of several selected factories acts on all of them; anywhere else it acts on the one clicked.
  const afterBulk = (done: string[]): void => {
    useTree.getState().clearSelection()
    if (route.page === 'factory' && done.includes(route.id)) navigate({ page: 'factories' })
  }
  const bulkItems = (chosen: Factory[]): MenuItem[] => [
    { id: 'archive', label: `Archive ${chosen.length} factories`, icon: 'archive', onSelect: () => void archiveFactories(chosen).then(afterBulk) },
    { id: 'delete', label: `Delete ${chosen.length} factories…`, icon: 'trash', danger: true, separated: true, onSelect: () => void deleteFactories(chosen).then((done) => (done.length > 0 ? afterBulk(done) : undefined)) }
  ]
  const chosen = picked ? everyFactory.filter((f) => selected[f.id]) : []
  const several = chosen.length > 1
  return (
    <ContextMenu items={several ? bulkItems(chosen) : items}>
    <li className={`ptree__item ptree__item--level${level}${picked ? ' is-selected' : ''}`} aria-selected={picked || undefined}>
      <Link
        to={{ page: 'factory', id: factory.id, tab: 'task' }}
        className={`sidebar__link sidebar__link--factory${current ? ' is-active' : ''}`}
        aria-current={current ? 'page' : undefined}
        title={factory.name}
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
        {running ? <span className="sidebar__live" role="img" aria-label="Running" /> : null}
      </Link>
      <span className="ptree__actions">
        <Menu iconOnly size="sm" align="end" label={`Actions for ${factory.name}`} items={items} />
      </span>
      {dialog}
    </li>
    </ContextMenu>
  )
}

function ProjectRow({ group, runningIds, activeFactoryId, activeProjectId }: { group: TreeGroup; runningIds: ReadonlySet<string>; activeFactoryId: string | undefined; activeProjectId: string | undefined }) {
  const project: Project | null = group.project
  const open = useTree((s) => !s.collapsed[group.key])
  const toggle = useTree((s) => s.toggle)
  const listId = useId()
  const name = project?.name ?? 'Needs a project'
  const running = group.factories.some((f) => runningIds.has(f.id))

  return (
    <li className="ptree__group">
      <div className={`ptree__project${project && activeProjectId === project.id ? ' is-active' : ''}`}>
        <button type="button" className="ptree__toggle" aria-expanded={open} aria-controls={listId} onClick={() => toggle(group.key)} title={open ? `Fold ${name}` : `Unfold ${name}`}>
          <Icon name="chevronRight" size={12} className="chevron-turn" />
          <span className="sr-only">{open ? `Fold ${name}` : `Unfold ${name}`}</span>
        </button>
        {project ? (
          <Link to={{ page: 'projects', id: project.id }} className="ptree__name" title={project.path}>
            <Icon name="folder" size={14} />
            <span className="truncate">{name}</span>
            {!open && running ? <span className="sidebar__live" role="img" aria-label="Running inside" /> : null}
          </Link>
        ) : (
          <span className="ptree__name ptree__name--plain">
            <Icon name="layers" size={14} />
            <span className="truncate">{name}</span>
          </span>
        )}
        {project ? (
          <span className="ptree__actions">
            <Menu iconOnly size="sm" align="end" label={`Actions for project ${name}`} items={projectMenuItems(project)} />
          </span>
        ) : null}
      </div>
      <Collapse open={open} id={listId}>
        <ul className="ptree__children" aria-label={`Factories in ${name}`}>
          {group.factories.length === 0 ? (
            <li className="sidebar__hint ptree__empty">
              No factories yet.{' '}
              {project ? <button type="button" className="link-button" onClick={() => void newFactoryInProject(project)}>New factory</button> : null}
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
        <h2 id="sb-projects" className="sidebar__heading">Your factories</h2>
      </div>

      {factories.state === 'error' && factories.data.length === 0 ? (
        <p className="sidebar__hint" role="alert">
          Could not load your factories. <button type="button" className="link-button" onClick={() => void loadFactories()}>Retry</button>
        </p>
      ) : factories.state !== 'ready' && empty ? (
        <p className="sidebar__hint" role="status">Loading…</p>
      ) : empty ? (
        <p className="sidebar__hint">
          Factories live inside a project folder. <button type="button" className="link-button" onClick={() => void addProjectFromFolder()}>Add project</button>
        </p>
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

      {archived > 0 ? (
        <Button variant="ghost" size="sm" icon="archive" className="ptree__archived" onClick={() => setArchivedOpen(true)}>
          Archived ({archived})
        </Button>
      ) : null}
    </section>
  )
}
