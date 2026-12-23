import { useId, useMemo, useState } from 'react'
import { Collapse } from 'aifactory-ui'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonBlock } from '@/components/Skeleton'
import { waitedFor } from '@/kit/decisions'
import { useNow } from '@/lib/clock'
import { pendingDecisions, type Decision } from '@/lib/decisions'
import { followUpsLabel } from '@/lib/followUps'
import { formatRelative } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { openRun, useRuns } from '@/state/runs'
import { gateLabel, GatePanel } from '../runs/GatePanel'
import './needs.css'

/** One waiting step. Its line opens in place onto the same panel, and so the same approval, as the run's own page. */
function WaitingItem({ decision, open, onToggle, now }: { decision: Decision; open: boolean; onToggle(): void; now: number }) {
  const id = useId()
  const waited = waitedFor(decision.since, now)
  return (
    <Card as="li" className={`needs-item${open ? ' needs-item--open' : ''}`}>
      <div className="needs-item__head">
        <button type="button" className="needs-item__toggle" data-nav-item aria-expanded={open} aria-controls={id} onClick={onToggle}>
          <Icon name="chevronRight" size={16} className="needs-item__chevron" />
          <span className="needs-item__text">
            <span className="needs-item__title truncate">{gateLabel(decision.step, decision.gate)}</span>
            <span className="needs-item__where truncate">{decision.factoryName} · {decision.step.title} · {waited === 'just now' ? waited : `waiting ${waited}`}</span>
          </span>
        </button>
        <Button size="sm" variant="ghost" onClick={() => openRun(decision.factoryId, decision.runId)}>Open run</Button>
        {open ? null : <Button size="sm" onClick={onToggle}>Answer</Button>}
      </div>
      <Collapse open={open} id={id}>
        {open ? (
          <div className="needs-item__panel">
            <GatePanel runId={decision.runId} step={decision.step} gate={decision.gate} projectPath={decision.projectPath} />
          </div>
        ) : null}
      </Collapse>
    </Card>
  )
}

/**
 * Runs that still have follow-ups nobody dealt with (ADR-0084). It asks the history, not the live runs: the live store
 * holds the last few runs only, and a follow-up is worth finding weeks later.
 */
function useFollowUpRuns() {
  // Any run that ends or changes a follow-up may change the list: reload when the live store moves.
  const stamp = useRuns((s) => Object.values(s.live).map((l) => `${l.run.id}:${l.run.status}:${l.run.stepRuns.length}:${l.run.stepRuns.reduce((n, st) => n + (st.followUps?.filter((f) => !f.dismissedAt && !f.startedRunId).length ?? 0), 0)}`).join('|'))
  return useAsync(() => api.runs.list({ openFollowUps: true }), [stamp])
}

/** Everything waiting on a person, across every factory, then the work the steps noticed and left out (ADR-0177). */
export function NeedsYouPage() {
  useDocumentTitle('Needs you · Forgeloop')
  const live = useRuns((s) => s.live)
  const decisions = useMemo(() => pendingDecisions(live), [live])
  const now = useNow()
  const followUps = useFollowUpRuns()
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({})
  // The one that has waited longest is open already; several can be open at once, so half an answer is never lost by opening another.
  const isOpen = (key: string): boolean => toggled[key] ?? key === decisions[0]?.key
  const rows = followUps.data ?? []
  const nothing = decisions.length === 0 && rows.length === 0 && !followUps.error && !(followUps.loading && !followUps.data)

  return (
    <div className="page">
      <PageHeader title="Needs you" subtitle="Runs that wait for your answer, and follow-ups to deal with." />
      <div className="page__inner needs">
        {nothing ? (
          <EmptyState icon="bell" title="Nothing needs you" description="When a run waits for an approval or an answer, it shows up here.">
            <Button onClick={() => navigate({ page: 'factories' })}>Go to factories</Button>
          </EmptyState>
        ) : (
          <>
            {decisions.length > 0 ? (
              <section aria-label="Waiting for your answer" className="needs__group">
                <ul className="needs__list">
                  {decisions.map((d) => (
                    <WaitingItem key={d.key} decision={d} now={now} open={isOpen(d.key)} onToggle={() => setToggled((t) => ({ ...t, [d.key]: !isOpen(d.key) }))} />
                  ))}
                </ul>
              </section>
            ) : (
              <p className="muted">No run is waiting for you.</p>
            )}
            {followUps.error ? (
              <ErrorState compact title="Could not load follow-ups" message={followUps.error} onRetry={followUps.reload} />
            ) : followUps.loading && !followUps.data ? (
              <SkeletonBlock rows={3} label="Loading follow-ups" />
            ) : rows.length > 0 ? (
              <section aria-labelledby="needs-followups" className="needs__group">
                <h2 id="needs-followups" className="needs__title">Follow-ups</h2>
                <p className="muted needs__lead">Work a step noticed and left out. Open the run to start it, make it an issue or dismiss it.</p>
                <ul className="needs__list needs__list--rows">
                  {rows.map((r) => (
                    <li key={r.id}>
                      <Link to={{ page: 'factory', id: r.factoryId, tab: 'task', runId: r.id }} className="needs-row" data-nav-item onClick={(e) => { e.preventDefault(); openRun(r.factoryId, r.id) }}>
                        <span className="needs-item__text">
                          <span className="needs-item__title truncate">{r.input}</span>
                          <span className="needs-item__where truncate">{r.factoryName} · {formatRelative(r.startedAt, now)}</span>
                        </span>
                        <Badge>{followUpsLabel(r.openFollowUps ?? 0)}</Badge>
                        <Icon name="chevronRight" size={16} />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
