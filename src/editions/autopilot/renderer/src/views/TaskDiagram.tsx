import { useState, type ReactNode } from 'react'
import { AgentOrchestration, type OrchEvent, type OrchNode, type TraceRow } from 'aifactory-ui'
import { AlertTriangle, Bot, CheckCheck, ClipboardList, Code2, GitMerge, GitPullRequest, Hammer, Info, ListChecks, Monitor, RotateCcw, ScanSearch, ShieldCheck, Terminal, UserCheck, Workflow } from 'lucide-react'
import type { TaskRow } from '@autopilot/shared/types'
import { statusOf, type orchestrationOf, type OrchestrationEvent, type OrchestrationKind } from '../lib/work'

const STATUS_LABELS = { done: 'Done', running: 'Running', failed: 'Failed', needs: 'Needs you', queued: 'Not started' } as const
const ICON: Record<OrchestrationKind, ReactNode> = {
  task: <ClipboardList />,
  plan: <ListChecks />,
  read: <ScanSearch />,
  implement: <Code2 />,
  verify: <Workflow />,
  check: <Terminal />,
  review: <ShieldCheck />,
  fix: <Hammer />,
  ui: <Monitor />,
  'pull-request': <GitPullRequest />,
  ci: <CheckCheck />,
  approval: <UserCheck />,
  merge: <GitMerge />,
  tracker: <Bot />
}
const EVENT_ICON: Record<OrchestrationEvent['kind'], ReactNode> = { info: <Info />, retry: <RotateCcw />, error: <AlertTriangle /> }

/** The whole task on the kit's canvas, with its timeline, the tokens of each card and what happened when under it. */
export function TaskDiagram({ row, drawn, live }: { row: TaskRow; drawn: ReturnType<typeof orchestrationOf>; live: boolean }) {
  const [view, setView] = useState('trace')
  const [open, setOpen] = useState(true)
  const nodes: OrchNode[] = drawn.nodes.map((n) => ({
    id: n.id,
    tag: n.tag,
    name: n.name,
    icon: ICON[n.kind],
    status: n.status,
    task: n.task,
    tools: [],
    model: n.model,
    x: n.x,
    y: n.y,
    ...(n.parent ? { parent: n.parent } : {}),
    ...(n.cost ? { cost: n.cost } : {}),
    ...(n.time ? { time: n.time } : {}),
    ...(n.liveSeconds !== undefined ? { liveSeconds: n.liveSeconds } : {}),
    ...(n.usage ? { usage: n.usage } : {})
  }))
  const kindOf = new Map(drawn.nodes.map((n) => [n.id, n.kind]))
  const rows: TraceRow[] = drawn.rows.map((r) => ({ ...r, icon: ICON[kindOf.get(r.id) ?? (r.depth > 0 ? 'check' : 'implement')] }))
  const events: OrchEvent[] = drawn.events.map((e) => ({ ...e, icon: EVENT_ICON[e.kind] }))
  return (
    <div className="ap-diagram" data-open={open}>
      <p className="ap-muted">Press a card for its details. Drag to move the drawing.</p>
      <AgentOrchestration
        className="ap-diagram__kit"
        canvasClassName="ap-diagram__canvas"
        workflow="Every step of this task"
        runId=""
        liveLabel={live ? 'Live' : statusOf(row).label}
        nodes={nodes}
        rootId={drawn.rootId}
        statusLabels={STATUS_LABELS}
        defaultZoom={72}
        labels={{ noAgents: 'Nothing to draw yet.', agent: 'Step', noEvents: 'Nothing has happened yet.', panel: 'Step details', subAgents: 'Steps', eventKinds: { tool: 'Tool call', retry: 'New round', error: 'Error', info: 'Info' } }}
        trace={{
          tabs: [
            { id: 'trace', label: 'Timeline' },
            { id: 'cost', label: 'Tokens' },
            { id: 'events', label: 'Log' }
          ],
          header: 'Step',
          rows,
          stats: { progress: `${rows.filter((r) => !r.running).length} of ${rows.length}`, tokens: drawn.totals.tokens, tokensPerSec: 0, cost: drawn.totals.cost, costPerSec: 0 },
          runSeconds: drawn.runSeconds,
          events
        }}
        tab={view}
        onTabChange={setView}
        traceOpen={open}
        onTraceOpenChange={setOpen}
        formatTokens={(n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)))}
      />
    </div>
  )
}
