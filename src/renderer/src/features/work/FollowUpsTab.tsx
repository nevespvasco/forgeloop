import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { SkeletonBlock } from '@/components/Skeleton'
import { followUpsLabel } from '@/lib/followUps'
import { useAsync } from '@/lib/hooks'
import { openRun, useRuns } from '@/state/runs'
import { formatRelative } from '@/lib/format'
import { useNow } from '@/lib/clock'

/**
 * Runs that still have follow-ups nobody dealt with (ADR-0084). It asks the history, not the live runs: the live store
 * holds the last few runs only, and a follow-up is worth finding weeks later.
 */
export function FollowUpsTab() {
  // Any run that ends or changes a follow-up may change the list: reload when the live store moves.
  const stamp = useRuns((s) => Object.values(s.live).map((l) => `${l.run.id}:${l.run.status}:${l.run.stepRuns.length}:${l.run.stepRuns.reduce((n, st) => n + (st.followUps?.filter((f) => !f.dismissedAt && !f.startedRunId).length ?? 0), 0)}`).join('|'))
  const state = useAsync(() => api.runs.list({ openFollowUps: true }), [stamp])
  const now = useNow()
  if (state.loading && !state.data) return <div className="work__fill"><SkeletonBlock rows={5} label="Loading follow-ups" /></div>
  if (state.error) return <div className="work__fill"><ErrorState title="Could not load follow-ups" message={state.error} onRetry={state.reload} /></div>
  const rows = state.data ?? []
  if (rows.length === 0) {
    return (
      <div className="work__fill">
        <EmptyState icon="list" title="No follow-ups" description="When a step lists work it noticed and left out, it shows up here until you start a run from it, turn it into an issue or dismiss it." />
      </div>
    )
  }
  return (
    <div className="work__fill">
      <ul className="decisions__list" aria-label="Runs with follow-ups">
        {rows.map((r) => (
          <li key={r.id} className="decision">
            <div className="decision__head">
              <span className="decision__what">
                <span className="decision__factory truncate">{r.factoryName}</span>
                <span className="decision__step truncate">{r.input}</span>
              </span>
              <Badge icon="list">{followUpsLabel(r.openFollowUps ?? 0)}</Badge>
              <span className="decision__since faint">{formatRelative(r.startedAt, now)}</span>
              <Button size="sm" variant="ghost" icon="arrowRightSmall" onClick={() => openRun(r.factoryId, r.id)}>Open run</Button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
