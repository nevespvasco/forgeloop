import { useMemo, useState, type ReactNode } from 'react'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { PageHeader } from '@/components/PageHeader'
import { Row, Rows, RowsHeading } from '@/components/Rows'
import { SkeletonBlock } from '@/components/Skeleton'
import { SplitView } from '@/components/SplitView'
import { waitedFor } from '@/kit/decisions'
import { useNow } from '@/lib/clock'
import { pendingDecisions } from '@/lib/decisions'
import { followUpsLabel } from '@/lib/followUps'
import { formatRelative } from '@/lib/format'
import { useAsync, useDocumentTitle } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { openRun, useLiveRun, useRuns } from '@/state/runs'
import { FollowUpsPanel } from '../runs/FollowUpsPanel'
import { gateLabel, GatePanel } from '../runs/GatePanel'
import './needs.css'

/** The right pane: what the row is about, the way to its run, then the panel that answers it. */
function Pane({ title, where, onOpen, hidden, children }: { title: string; where: string; onOpen(): void; hidden?: boolean; children: ReactNode }) {
  return (
    <div className="needs-pane" hidden={hidden}>
      <div className="pane__head">
        <div className="pane__title">
          <h2 className="truncate">{title}</h2>
          <p className="needs-pane__where truncate">{where}</p>
        </div>
        <Button size="sm" variant="ghost" onClick={onOpen}>Open run</Button>
      </div>
      <div className="pane__scroll"><div className="pane__body">{children}</div></div>
    </div>
  )
}

/** The follow-ups of one run, dealt with here like on the run's own page. */
function RunFollowUps({ runId }: { runId: string }) {
  const { live, load, retry } = useLiveRun(runId)
  if (live) return <FollowUpsPanel run={live.run} />
  if (load?.status === 'error') return <ErrorState compact title="Could not load this run" message={load.message} onRetry={retry} />
  if (load?.status === 'missing') return <p className="muted">This run was deleted.</p>
  return <SkeletonBlock rows={4} label="Loading follow-ups" />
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

/** Everything waiting on a person, across every factory, then the work the steps noticed and left out (ADR-0177): a list, and the answer beside it. */
export function NeedsYouPage() {
  useDocumentTitle('Needs you · Forgeloop')
  const live = useRuns((s) => s.live)
  const decisions = useMemo(() => pendingDecisions(live), [live])
  const now = useNow()
  const followUps = useFollowUpRuns()
  const rows = followUps.data ?? []
  // Undefined until something is chosen: then the one that has waited longest. Null after going back to the list.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined)
  // Panels already opened stay in the page while they are hidden, so half an answer is never lost by looking at another question.
  const [visited, setVisited] = useState<Readonly<Record<string, true>>>({})
  const first = decisions[0]?.key ?? rows[0]?.id
  const known = (key: string): boolean => decisions.some((d) => d.key === key) || rows.some((r) => r.id === key)
  const current = chosen === null ? undefined : chosen !== undefined && known(chosen) ? chosen : first
  const choose = (key: string): void => {
    setVisited((v) => ({ ...v, ...(current ? { [current]: true as const } : {}), [key]: true }))
    setChosen(key)
  }
  const nothing = decisions.length === 0 && rows.length === 0 && !followUps.error && !(followUps.loading && !followUps.data)
  const run = rows.find((r) => r.id === current)
  const waited = (since: number): string => waitedFor(since, now)

  return (
    <div className="page">
      <PageHeader title="Needs you" {...(decisions.length + rows.length > 0 ? { count: decisions.length + rows.length } : {})} />
      {nothing ? (
        <EmptyState icon="bell" title="Nothing needs you" description="When a run waits for an approval or an answer, it shows up here.">
          <Button onClick={() => navigate({ page: 'factories' })}>Go to factories</Button>
        </EmptyState>
      ) : (
        <SplitView
          name="needs"
          detailLabel="Answer"
          initial={64}
          onBack={() => setChosen(null)}
          detail={
            current ? (
              <>
                {decisions.filter((d) => d.key === current || visited[d.key]).map((d) => (
                  <Pane key={d.key} hidden={d.key !== current} title={gateLabel(d.step, d.gate)} where={`${d.factoryName} · ${d.step.title}`} onOpen={() => openRun(d.factoryId, d.runId)}>
                    <GatePanel runId={d.runId} step={d.step} gate={d.gate} projectPath={d.projectPath} />
                  </Pane>
                ))}
                {run ? (
                  <Pane key={run.id} title={run.input} where={run.factoryName} onOpen={() => openRun(run.factoryId, run.id)}>
                    <RunFollowUps runId={run.id} />
                  </Pane>
                ) : null}
              </>
            ) : null
          }
        >
          <div className="pane__scroll">
            {decisions.length > 0 ? (
              <section aria-label="Waiting for your answer">
                <RowsHeading count={decisions.length}>Waiting for your answer</RowsHeading>
                <Rows label="Waiting for your answer">
                  {decisions.map((d) => (
                    <Row key={d.key} selected={d.key === current} onSelect={() => choose(d.key)} title={gateLabel(d.step, d.gate)} sub={`${d.factoryName} · ${d.step.title}`} end={<span title="How long it has waited">{waited(d.since)}</span>} icon={<Icon name="bell" size={16} />} />
                  ))}
                </Rows>
              </section>
            ) : null}
            {followUps.error ? (
              <ErrorState compact title="Could not load follow-ups" message={followUps.error} onRetry={followUps.reload} />
            ) : followUps.loading && !followUps.data ? (
              <div className="pane__body"><SkeletonBlock rows={3} label="Loading follow-ups" /></div>
            ) : rows.length > 0 ? (
              <section aria-label="Follow-ups">
                <RowsHeading count={rows.length}>Follow-ups</RowsHeading>
                <Rows label="Follow-ups">
                  {rows.map((r) => (
                    <Row key={r.id} selected={r.id === current} onSelect={() => choose(r.id)} title={r.input} sub={`${r.factoryName} · ${followUpsLabel(r.openFollowUps ?? 0)}`} end={formatRelative(r.startedAt, now)} icon={<Icon name="bookmark" size={16} />} />
                  ))}
                </Rows>
              </section>
            ) : null}
          </div>
        </SplitView>
      )}
    </div>
  )
}
