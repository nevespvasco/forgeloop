import { useEffect } from 'react'
import { AgentOrchestration, type OrchNode, type TraceRow } from '@nevespvasco/dark-ui-kit'
import type { TaskRow } from '@autopilot/shared/types'
import { api } from '../api'
import { useLoad } from '../hooks'
import { orchestrationOf, PHASE_LABEL } from '../lib/work'

const glyph = <span aria-hidden="true">●</span>
const STATUS_LABELS = { done: 'Done', running: 'Running', failed: 'Failed', needs: 'Needs you', queued: 'Queued' } as const

/** How one task is running: the steps of its run as cards, with the trace under them (the kit's orchestration layout). */
export function TaskDetail({ row }: { row: TaskRow }) {
  const run = useLoad(async () => (row.runId ? api.runs.get(row.runId) : null), [row.runId, row.phase])
  const { reload } = run
  // A running task is asked about every few seconds; a finished one is read once.
  useEffect(() => {
    if (row.phase !== 'working') return
    const timer = setInterval(() => void reload(), 4000)
    return () => clearInterval(timer)
  }, [row.phase, reload])

  if (!row.runId) return <section className="ap-card"><h2>{row.taskId}</h2><p className="ap-muted">{row.reason ?? PHASE_LABEL[row.phase]}</p></section>
  if (run.loading) return <p className="ap-muted" role="status">Loading the run…</p>
  if (run.error || !run.data) return <p role="alert" className="ap-card">Could not read the run: {run.error ?? 'it is gone'}</p>

  const drawn = orchestrationOf(run.data, `${row.taskId} ${row.title}`)
  const nodes: OrchNode[] = drawn.nodes.map((n) => ({ ...n, icon: glyph, tools: [], ...(n.cost ? { cost: n.cost } : {}) }))
  const rows: TraceRow[] = drawn.rows.map((r) => ({ ...r, icon: glyph }))
  const total = Math.max(10, Math.ceil(drawn.runSeconds))
  return (
    <section className="ap-card" aria-label={`Run of ${row.taskId}`}>
      <h2>{row.taskId}: how it runs</h2>
      {row.reason ? <p className="ap-muted">{row.reason}</p> : null}
      <div className="ap-orch">
        <AgentOrchestration
          workflow={run.data.factory.name}
          runId={run.data.id}
          liveLabel={row.phase === 'working' ? 'Live' : PHASE_LABEL[row.phase]}
          nodes={nodes}
          rootId={drawn.rootId}
          statusLabels={STATUS_LABELS}
          trace={{
            tabs: [{ id: 'steps', label: 'Steps', badge: rows.length }],
            header: 'Steps of this task',
            axis: [0, 0.25, 0.5, 0.75, 1].map((f) => ({ s: Math.round(total * f), label: `${Math.round(total * f)}s` })),
            rows,
            stats: { progress: `${rows.filter((r) => !r.running).length} of ${rows.length}`, tokens: run.data.usage.inputTokens + run.data.usage.outputTokens, tokensPerSec: 0, cost: run.data.usage.costUsd ?? 0, costPerSec: 0 },
            runSeconds: drawn.runSeconds
          }}
          onStop={() => void api.work.stopTask(row.projectId, row.taskId)}
          canvasClassName="ap-orch__canvas"
        />
      </div>
    </section>
  )
}
