import { useEffect, useMemo, useRef, useState } from 'react'
import type { RunSummary } from '@shared/domain'
import { workItemLabel } from '@shared/work'
import { HoverCard } from '@/components/HoverCard'
import { useFlipList } from '@/lib/flip'
import { api } from '@/api'
import { Badge, StatusIcon } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { CostLabel } from '@/components/CostLabel'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { MetaRow } from '@/components/MetaRow'
import { RelativeTime } from '@/components/RelativeTime'
import { SectionHeading } from '@/components/SectionHeading'
import { SkeletonBlock } from '@/components/Skeleton'
import { ResultCount, Toolbar } from '@/components/Toolbar'
import { boardColumns, liveInProject, overlayLive, type BoardColumn } from '@/lib/board'
import { excerpt, pluralize } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { prefKey, readPref } from '@/lib/storageKeys'
import { useCatalog } from '@/state/catalog'
import { openRun, useLiveSummaries, useRuns } from '@/state/runs'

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

function RunCard({ run, project }: { run: RunSummary; project?: string | undefined }) {
  const what = run.origin ? `${workItemLabel(run.origin.ref)} · ${run.origin.title}` : excerpt(run.input, 110) || 'Empty task'
  return (
    <li data-flip-key={run.id}>
      <HoverCard
        content={
          <>
            <p className="hovercard__title">{project ? `${run.factoryName} · ${project}` : run.factoryName}</p>
            <p className="hovercard__text">{run.input || 'Empty task'}</p>
            <p className="hovercard__meta">
              {[pluralize(run.stepCount, 'step'), run.models.join(', ') || null, run.failedStep ? `failed at ${run.failedStep}` : null].filter(Boolean).join(' · ')}
            </p>
          </>
        }
      >
        <Card as="div" interactive flush>
          <button type="button" className="board-card" data-nav-item onClick={() => openRun(run.factoryId, run.id)}>
            <span className="board-card__head">
              <StatusIcon status={run.status} />
              <span className="board-card__factory truncate">{run.factoryName}</span>
              {project ? <span className="board-card__project faint truncate">{project}</span> : null}
            </span>
            <span className="board-card__task">{what}</span>
            <MetaRow
              items={[
                run.origin ? <Badge key="origin" icon={run.origin.ref.source === 'github' ? 'branch' : 'file'}>{run.origin.ref.source === 'github' ? 'GitHub' : 'Notion'}</Badge> : null,
                run.failedStep ? <span key="failed" className="board-card__failed truncate">failed at {run.failedStep}</span> : null,
                <CostLabel key="cost" usage={run.usage} fallback="not priced" focusable={false} />,
                <RelativeTime key="when" at={run.startedAt} />
              ]}
            />
          </button>
        </Card>
      </HoverCard>
    </li>
  )
}

function Column({ column, projectOf }: { column: BoardColumn; projectOf?: ((run: RunSummary) => string | undefined) | undefined }) {
  return (
    <section className={`board__column board__column--${column.id}${column.total > 0 ? ' has-items' : ''}`} aria-labelledby={`board-${column.id}`}>
      <div className="board__head">
        <SectionHeading as="h2" id={`board-${column.id}`} size="sub" count={column.total}>{column.title}</SectionHeading>
      </div>
      {column.runs.length === 0 ? (
        <EmptyState inline title={column.empty} />
      ) : (
        <ul className="board__cards">{column.runs.map((run) => <RunCard key={run.id} run={run} project={projectOf?.(run)} />)}</ul>
      )}
      {column.total > column.runs.length ? (
        <EmptyState inline title={`Showing the latest ${column.runs.length} of ${column.total}.`}>
          <Button variant="link" onClick={() => navigate({ page: 'history' })}>See all in History</Button>
        </EmptyState>
      ) : null}
    </section>
  )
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

  // A card that changes column (a run starts, waits for you, finishes) glides there instead of jumping.
  const boardRef = useRef<HTMLDivElement>(null)
  useFlipList(boardRef, columns.map((c) => `${c.id}:${c.runs.map((r) => r.id).join('.')}`).join('|'))

  const toolbar =
    projects.length > 1 || projectId ? (
      <Toolbar className="board__toolbar" end={<ResultCount count={columns.reduce((sum, c) => sum + c.total, 0)} noun="run" />}>
        <Select aria-label="Show runs of project" value={projectId} onChange={(e) => choose(e.target.value)}>
          <option value="">All projects</option>
          {projects.filter((p) => !p.archivedAt || p.id === projectId).map((p) => <option key={p.id} value={p.id}>{p.name}{p.archivedAt ? ' (archived)' : ''}</option>)}
        </Select>
      </Toolbar>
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
      {error ? (
        <div className="board__notice">
          <div className="callout callout--warning" role="status">
            <Icon name="alert" size={16} />
            <div className="callout__body">
              Could not refresh the board: {error}. These are the runs from before.{' '}
              <Button variant="link" onClick={reload}>Try again</Button>
            </div>
          </div>
        </div>
      ) : null}
      <div ref={boardRef} className="board" aria-busy={loading}>
        {columns.map((column) => <Column key={column.id} column={column} projectOf={projectOf} />)}
        <p className="sr-only" role="status">Board updated</p>
      </div>
    </>
  )
}
