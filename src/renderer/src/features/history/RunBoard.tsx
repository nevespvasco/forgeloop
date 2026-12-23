import { useEffect, useMemo, useState } from 'react'
import type { RunSummary } from '@shared/domain'
import { api } from '@/api'
import { StatusPill } from '@/components/Badge'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Select } from '@/components/Fields'
import { Link } from '@/components/Link'
import { SkeletonBlock } from '@/components/Skeleton'
import { taskTitle } from '@/features/runs/runView'
import { boardColumns, liveInProject, overlayLive } from '@/lib/board'
import { useNow } from '@/lib/clock'
import { formatDuration, formatRelative } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { isActiveStatus } from '@/lib/runReducer'
import { prefKey, readPref } from '@/lib/storageKeys'
import { useCatalog } from '@/state/catalog'
import { useLiveSummaries, useRuns } from '@/state/runs'
import './board.css'

const PROJECT_PREF = 'board.project'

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

/** One run. The whole card is the link that opens it: whatever it waits for is answered there, never from here. */
function RunCard({ run, project, now }: { run: RunSummary; project: string | undefined; now: number }) {
  const active = isActiveStatus(run.status)
  const took = formatDuration((run.finishedAt ?? now) - run.startedAt)
  return (
    <li>
      <Link to={{ page: 'history', runId: run.id }} className="board-card" data-nav-item>
        <span className="board-card__title">{taskTitle(run.input).title}</span>
        <span className="muted board-card__line">{[run.factoryName, project].filter(Boolean).join(' · ')}</span>
        <span className="board-card__foot">
          <StatusPill status={run.status} />
          <span className="muted">{active ? took : `${took} · ${formatRelative(run.startedAt, now)}`}</span>
        </span>
      </Link>
    </li>
  )
}

/** Runs by state, across every project or within one: what needs you, what is going, what ended early and what is done. */
export function RunBoard() {
  const finished = useRuns((s) => s.finishedTick)
  const started = useRuns((s) => s.startedTick)
  const live = useLiveSummaries()
  const projects = useCatalog((s) => s.projects.data)
  const projectsState = useCatalog((s) => s.projects.state)
  const factories = useCatalog((s) => s.factories.data)
  const now = useNow()
  const [chosen, setChosen] = useState(readProjectPref)
  // A remembered project that has since been deleted falls back to every project.
  const projectId = chosen && (projectsState !== 'ready' || projects.some((p) => p.id === chosen)) ? chosen : ''
  const choose = (next: string): void => {
    setChosen(next)
    writeProjectPref(next)
  }

  const { data, error, loading, reload } = useAsync(() => api.runs.list({ projectId: projectId || undefined, limit: 200 }), [finished, started, projectId])
  // A run that starts to wait changes status without finishing, so the list is asked again when a live status changes.
  const activeKey = Object.values(live).map((l) => `${l.id}:${l.status}`).join('|')
  useEffect(() => {
    if (data) reload()
    // Only status changes matter; `data` and `reload` are deliberately not dependencies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey])

  const projectOfFactory = useMemo(() => new Map(factories.map((f) => [f.id, f.projectId])), [factories])
  const columns = useMemo(() => {
    const stored = new Map((data ?? []).map((r) => [r.id, r.finishedAt]))
    const rows = overlayLive(data ?? [], liveInProject(live, projectId, projectOfFactory))
    // When it ended is the stored row's word, as its start is: the two together make the duration.
    return boardColumns(rows.map((r) => ({ ...r, finishedAt: stored.get(r.id) ?? r.finishedAt })))
  }, [data, live, projectId, projectOfFactory])
  // With every project on one board, each card says which project it belongs to.
  const projectOf = (run: RunSummary): string | undefined => {
    if (projectId || projects.length < 2) return undefined
    const id = run.projectId ?? projectOfFactory.get(run.factoryId)
    return projects.find((p) => p.id === id)?.name
  }

  const empty = columns.every((c) => c.total === 0)
  return (
    <>
      {projects.length > 1 || projectId ? (
        <div className="toolbar">
          <Select aria-label="Show runs of project" value={projectId} onChange={(e) => choose(e.target.value)}>
            <option value="">All projects</option>
            {projects.filter((p) => !p.archivedAt || p.id === projectId).map((p) => <option key={p.id} value={p.id}>{p.name}{p.archivedAt ? ' (archived)' : ''}</option>)}
          </Select>
        </div>
      ) : null}
      {error && !data ? (
        <ErrorState title="Could not load the board" message={error} onRetry={reload} />
      ) : loading && !data ? (
        <SkeletonBlock rows={8} label="Loading runs" />
      ) : empty && projectId ? (
        <EmptyState icon="layers" title="No runs in this project" description="Runs of its factories show up here once they start.">
          <Button onClick={() => choose('')}>Show all projects</Button>
        </EmptyState>
      ) : empty ? (
        <EmptyState icon="layers" title="No runs yet" description="Run a factory and it shows up here.">
          <Button variant="primary" onClick={() => navigate({ page: 'factories' })}>Go to factories</Button>
        </EmptyState>
      ) : (
        <div className="board">
          {columns.map((column) => (
            <section key={column.id} className="board__column" aria-labelledby={`board-${column.id}`}>
              <h2 id={`board-${column.id}`} className="board__title">{column.title} <span className="muted">{column.total}</span></h2>
              {column.runs.length === 0 ? (
                <p className="muted board__empty">{column.empty}</p>
              ) : (
                <ul className="board__cards">{column.runs.map((run) => <RunCard key={run.id} run={run} project={projectOf(run)} now={now} />)}</ul>
              )}
              {column.total > column.runs.length ? (
                <p className="muted board__empty">The latest {column.runs.length} of {column.total}. <Link to={{ page: 'history' }}>See all in the list</Link></p>
              ) : null}
            </section>
          ))}
        </div>
      )}
    </>
  )
}
