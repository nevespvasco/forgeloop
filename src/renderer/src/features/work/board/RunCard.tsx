import type { RunSummary } from '@shared/domain'
import { workItemLabel } from '@shared/work'
import { Badge, StatusIcon } from '@/components/Badge'
import { CostLabel } from '@/components/CostLabel'
import { HoverCard } from '@/components/HoverCard'
import { excerpt, formatRelative } from '@/lib/format'
import { openRun } from '@/state/runs'

/** One run on the board: what it is, how it stands, what it cost. The whole card opens the run. */
export function RunCard({ run, project }: { run: RunSummary; project?: string | undefined }) {
  const what = run.origin ? `${workItemLabel(run.origin.ref)} · ${run.origin.title}` : excerpt(run.input, 110) || 'Empty task'
  return (
    <li data-flip-key={run.id}>
      <HoverCard
        content={
          <>
            <p className="hovercard__title">{project ? `${run.factoryName} · ${project}` : run.factoryName}</p>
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
            {project ? <span className="board-card__project faint truncate">{project}</span> : null}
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
