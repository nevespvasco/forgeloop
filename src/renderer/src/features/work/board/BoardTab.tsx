import { useEffect, useMemo, useState } from 'react'
import type { RunSummary } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { boardColumns, liveInProject, overlayLive } from '@/lib/board'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { prefKey, readPref } from '@/lib/storageKeys'
import { useCatalog } from '@/state/catalog'
import { openRun, useLiveSummaries, useRuns } from '@/state/runs'
import { AgentInboxBoard, type AgentInboxBoardProps } from '@nevespvasco/dark-ui-kit'
import { boardTabs, columnOfRun, INBOX_COLUMNS, toBoardTask } from '@/kit/board'
import { useNow } from '@/lib/clock'

const PROJECT_PREF = 'board.project'
const VIEW_PREF = 'board.view'

function readViewPref(): 'board' | 'list' {
  try {
    return readPref(window.localStorage, VIEW_PREF) === 'list' ? 'list' : 'board'
  } catch {
    return 'board'
  }
}

function writeViewPref(view: 'board' | 'list'): void {
  try {
    window.localStorage.setItem(prefKey(VIEW_PREF), view)
  } catch {
    /* the choice is a convenience */
  }
}

function readProjectPref(): string {
  try {
    return readPref(window.localStorage, PROJECT_PREF) ?? ''
  } catch {
    return ''
  }
}

function writeProjectPref(projectId: string): void {
  try {
    if (projectId) window.localStorage.setItem(prefKey(PROJECT_PREF), projectId)
    else window.localStorage.removeItem(prefKey(PROJECT_PREF))
  } catch {
    /* the choice is a convenience */
  }
}

/** What is waiting for you, running, failed and recently done, across every factory or within one project. */
export function BoardTab() {
  const finished = useRuns((s) => s.finishedTick)
  const started = useRuns((s) => s.startedTick)
  const live = useLiveSummaries()
  const projects = useCatalog((s) => s.projects.data)
  const projectsState = useCatalog((s) => s.projects.state)
  const factories = useCatalog((s) => s.factories.data)
  const [chosen, setChosen] = useState(readProjectPref)
  // A remembered project that has since been deleted falls back to every project.
  const projectId = chosen && (projectsState !== 'ready' || projects.some((p) => p.id === chosen)) ? chosen : ''
  const choose = (next: string): void => {
    setChosen(next)
    writeProjectPref(next)
  }

  const { data, error, loading, reload } = useAsync(() => api.runs.list({ projectId: projectId || undefined, limit: 200 }), [finished, started, projectId])

  // A run that is waiting for approval changes status without finishing, so refresh the list when the live count changes.
  const activeKey = Object.values(live).map((l) => `${l.id}:${l.status}`).join('|')
  useEffect(() => {
    if (data) reload()
    // Only status changes matter; `data` and `reload` are deliberately not dependencies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey])

  const projectOfFactory = useMemo(() => new Map(factories.map((f) => [f.id, f.projectId])), [factories])
  const columns = useMemo(
    () => boardColumns(overlayLive(data ?? [], liveInProject(live, projectId, projectOfFactory))),
    [data, live, projectId, projectOfFactory]
  )
  // With every project on one board, each card says which project it belongs to.
  const projectOf = useMemo(() => {
    if (projectId || projects.length < 2) return undefined
    const names = new Map(projects.map((p) => [p.id, p.name]))
    return (run: RunSummary) => {
      const id = projectOfFactory.get(run.factoryId)
      return id ? names.get(id) : undefined
    }
  }, [projectId, projects, projectOfFactory])

  // The kit's inbox edits its own copy of the list when a run is approved or rejected: the list is the app's, so nothing here does.
  const now = useNow()
  const items = useMemo(() => columns.flatMap((c) => c.runs).map((run) => toBoardTask(run, projectOf?.(run), now)), [columns, projectOf, now])
  const runs = useMemo(() => new Map(columns.flatMap((c) => c.runs).map((r) => [r.id, r])), [columns])
  const open = (id: string): void => {
    const run = runs.get(id)
    if (run) openRun(run.factoryId, run.id)
  }
  const tabs = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const c of columns) for (const r of c.runs) counts[columnOfRun(r)] = (counts[columnOfRun(r)] ?? 0) + 1
    return boardTabs(counts)
  }, [columns])
  const [selected, setSelected] = useState('')
  const [filter, setFilter] = useState('all')
  const [view, setView] = useState<NonNullable<AgentInboxBoardProps['view']>>(readViewPref)
  const changeView = (next: typeof view): void => {
    setView(next)
    writeViewPref(next)
  }
  const more = columns.filter((c) => c.total > c.runs.length)

  const toolbar =
    projects.length > 1 || projectId ? (
      <div className="board__toolbar toolbar">
        <Select aria-label="Show runs of project" value={projectId} onChange={(e) => choose(e.target.value)}>
          <option value="">All projects</option>
          {projects.filter((p) => !p.archivedAt || p.id === projectId).map((p) => <option key={p.id} value={p.id}>{p.name}{p.archivedAt ? ' (archived)' : ''}</option>)}
        </Select>
      </div>
    ) : null

  if (error && !data) return <div className="work__fill"><ErrorState title="Could not load the board" message={error} onRetry={reload} /></div>
  if (loading && !data) return <div className="work__fill"><SkeletonBlock rows={8} label="Loading runs" /></div>
  if (columns.every((c) => c.total === 0)) {
    if (projectId) {
      return (
        <>
          {toolbar}
          <div className="work__fill">
            <EmptyState icon="layers" title="No runs in this project" description="Runs of this project's factories show up here once they start.">
              <Button icon="layers" onClick={() => choose('')}>Show all projects</Button>
            </EmptyState>
          </div>
        </>
      )
    }
    return (
      <div className="work__fill">
        <EmptyState icon="layers" title="No runs yet" description="Runs you start show up here by state, so what needs your approval is always one click away.">
          <Button variant="primary" icon="inbox" onClick={() => navigate({ page: 'work', tab: 'inbox' })}>Go to the inbox</Button>
        </EmptyState>
      </div>
    )
  }

  return (
    <>
      {toolbar}
      <div className="board" aria-busy={loading}>
        <AgentInboxBoard
          className="board__inbox"
          tasks={items}
          columns={INBOX_COLUMNS}
          tabs={tabs}
          selectedId={items[0]?.id ?? ''}
          selected={items.some((t) => t.id === selected) ? selected : items[0]?.id}
          onSelectTask={(id) => setSelected(id)}
          filter={filter}
          onFilterChange={setFilter}
          view={view}
          onViewChange={changeView}
          onOpen={(id) => open(id)}
          labels={{
            open: 'Open run',
            agent: 'Models',
            sources: 'Models used',
            read: (n) => `${n}`,
            tools: 'Steps',
            calls: (n) => `${n}`,
            empty: 'No runs in this view.'
          }}
        />
        {more.map((c) => (
          <p key={c.id} className="board__more faint">{c.title}: showing the latest {c.runs.length} of {c.total}. <button type="button" className="link-button" onClick={() => navigate({ page: 'history' })}>See all in History</button></p>
        ))}
        <p className="sr-only" role="status"><Icon name="info" /> Board updated</p>
      </div>
    </>
  )
}
