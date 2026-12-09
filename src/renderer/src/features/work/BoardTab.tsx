import { useEffect, useMemo, useRef } from 'react'
import type { RunSummary } from '@shared/domain'
import { workItemLabel } from '@shared/work'
import { HoverCard } from '@/components/HoverCard'
import { useFlipList } from '@/lib/flip'
import { api } from '@/api'
import { Badge, StatusIcon } from '@/components/Badge'
import { Button } from '@/components/Button'
import { CostLabel } from '@/components/CostLabel'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { boardColumns, overlayLive, type BoardColumn } from '@/lib/board'
import { excerpt, formatRelative } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { openRun, useLiveSummaries, useRuns } from '@/state/runs'

function Card({ run }: { run: RunSummary }) {
  const what = run.origin ? `${workItemLabel(run.origin.ref)} · ${run.origin.title}` : excerpt(run.input, 110) || 'Empty task'
  return (
    <li data-flip-key={run.id}>
      <HoverCard
        content={
          <>
            <p className="hovercard__title">{run.factoryName}</p>
            <p className="hovercard__text">{run.input || 'Empty task'}</p>
            <p className="hovercard__meta">
              {[`${run.stepCount} ${run.stepCount === 1 ? 'step' : 'steps'}`, run.models.join(', ') || null, run.failedStep ? `failed at ${run.failedStep}` : null].filter(Boolean).join(' · ')}
            </p>
          </>
        }
      >
      <button type="button" className="board-card" data-nav-item onClick={() => openRun(run.factoryId, run.id)}>
        <span className="board-card__head">
          <StatusIcon status={run.status} />
          <span className="board-card__factory truncate">{run.factoryName}</span>
        </span>
        <span className="board-card__task">{what}</span>
        <span className="board-card__meta">
          {run.origin ? <Badge icon={run.origin.ref.source === 'github' ? 'branch' : 'file'}>{run.origin.ref.source === 'github' ? 'GitHub' : 'Notion'}</Badge> : null}
          {run.failedStep ? <span className="board-card__failed truncate">failed at {run.failedStep}</span> : null}
          <span className="spacer" />
          <CostLabel usage={run.usage} fallback="not priced" focusable={false} />
          <span className="faint">{formatRelative(run.startedAt)}</span>
        </span>
      </button>
      </HoverCard>
    </li>
  )
}

function Column({ column }: { column: BoardColumn }) {
  return (
    <section className={`board__column board__column--${column.id}${column.total > 0 ? ' has-items' : ''}`} aria-labelledby={`board-${column.id}`}>
      <h2 id={`board-${column.id}`} className="board__title">
        {column.title} <span className="work__count">{column.total}</span>
      </h2>
      {column.runs.length === 0 ? (
        <p className="board__empty faint">{column.empty}</p>
      ) : (
        <ul className="board__cards">{column.runs.map((run) => <Card key={run.id} run={run} />)}</ul>
      )}
      {column.total > column.runs.length ? (
        <p className="board__more faint">Showing the latest {column.runs.length} of {column.total}. <button type="button" className="link-button" onClick={() => navigate({ page: 'history' })}>See all in History</button></p>
      ) : null}
    </section>
  )
}

/** What is waiting for you, running, failed and recently done, across every factory. */
export function BoardTab() {
  const finished = useRuns((s) => s.finishedTick)
  const started = useRuns((s) => s.startedTick)
  const live = useLiveSummaries()
  const { data, error, loading, reload } = useAsync(() => api.runs.list({ limit: 200 }), [finished, started])

  // A run that is waiting for approval changes status without finishing, so refresh the list when the live count changes.
  const activeKey = Object.values(live).map((l) => `${l.id}:${l.status}`).join('|')
  useEffect(() => {
    if (data) reload()
    // Only status changes matter; `data` and `reload` are deliberately not dependencies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey])

  const columns = useMemo(() => boardColumns(overlayLive(data ?? [], live)), [data, live])

  // A card that changes column (a run starts, waits for you, finishes) glides there instead of jumping.
  const boardRef = useRef<HTMLDivElement>(null)
  useFlipList(boardRef, columns.map((c) => `${c.id}:${c.runs.map((r) => r.id).join('.')}`).join('|'))

  if (error && !data) return <div className="work__fill"><ErrorState title="Could not load the board" message={error} onRetry={reload} /></div>
  if (loading && !data) return <div className="work__fill"><SkeletonBlock rows={8} label="Loading runs" /></div>
  if (columns.every((c) => c.total === 0)) {
    return (
      <div className="work__fill">
        <EmptyState icon="layers" title="No runs yet" description="Runs you start show up here by state, so what needs your approval is always one click away.">
          <Button variant="primary" icon="inbox" onClick={() => navigate({ page: 'work', tab: 'inbox' })}>Go to the inbox</Button>
        </EmptyState>
      </div>
    )
  }

  return (
    <div ref={boardRef} className="board" aria-busy={loading}>
      {columns.map((column) => <Column key={column.id} column={column} />)}
      <p className="sr-only" role="status"><Icon name="info" /> Board updated</p>
    </div>
  )
}
