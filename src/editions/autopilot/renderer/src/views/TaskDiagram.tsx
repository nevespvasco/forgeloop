import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AgentOrchestration, type OrchEvent, type OrchNode, type TraceRow } from 'aifactory-ui'
import { AlertTriangle, Bot, CheckCheck, ClipboardList, Code2, GitMerge, GitPullRequest, Hammer, Info, ListChecks, Monitor, RotateCcw, ScanSearch, ShieldCheck, Terminal, UserCheck, Workflow } from 'lucide-react'
import type { TaskRow } from '@autopilot/shared/types'
import { diagramView, statusOf, type orchestrationOf, type OrchestrationEvent, type OrchestrationKind } from '../lib/work'

const STATUS_LABELS = { done: 'Done', running: 'Running', failed: 'Failed', needs: 'Needs you', queued: 'Not started' } as const
const ICON: Record<OrchestrationKind, ReactNode> = {
  task: <ClipboardList data-kind="task" />,
  plan: <ListChecks data-kind="plan" />,
  read: <ScanSearch data-kind="read" />,
  implement: <Code2 data-kind="implement" />,
  verify: <Workflow data-kind="verify" />,
  check: <Terminal data-kind="check" />,
  review: <ShieldCheck data-kind="review" />,
  fix: <Hammer data-kind="fix" />,
  ui: <Monitor data-kind="ui" />,
  'pull-request': <GitPullRequest data-kind="pull-request" />,
  ci: <CheckCheck data-kind="ci" />,
  approval: <UserCheck data-kind="approval" />,
  merge: <GitMerge data-kind="merge" />,
  tracker: <Bot data-kind="tracker" />
}
const EVENT_ICON: Record<OrchestrationEvent['kind'], ReactNode> = { info: <Info />, retry: <RotateCcw />, error: <AlertTriangle /> }

/**
 * The whole task on the kit's canvas, edge to edge, with its timeline, the tokens of each card and what happened when a press away under it
 * (ADR-0178). It opens on the part that matters now: what needs you, runs or failed. A press on a card, on a line of the timeline or of the log
 * opens that step under the drawing (ADR-0180); the kit's own small panel stays closed, since it has no room for a prompt.
 */
export function TaskDiagram({ row, drawn, live, chosen, onChoose }: { row: TaskRow; drawn: ReturnType<typeof orchestrationOf>; live: boolean; chosen: string; onChoose(id: string): void }) {
  const [view, setView] = useState('trace')
  const [open, setOpen] = useState(false)
  const frame = useRef<HTMLDivElement>(null)
  // The room there is decides how large the cards are, so it is measured before the first drawing and again when it changes much.
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = frame.current
    if (!element) return
    const measure = (w: number): void => setWidth((was) => (Math.abs(was - w) < 60 ? was : Math.round(w)))
    measure(element.clientWidth)
    const watch = new ResizeObserver(([entry]) => entry && measure(entry.contentRect.width))
    watch.observe(element)
    return () => watch.disconnect()
  }, [])
  // The kit marks a card only together with its own panel, so the mark of the open one is put on here, after each drawing.
  useLayoutEffect(() => {
    for (const card of frame.current?.querySelectorAll('[data-node-id]') ?? []) {
      const on = card.getAttribute('data-node-id') === chosen
      card.toggleAttribute('data-chosen', on)
      card.querySelector('[data-node-card]')?.setAttribute('aria-pressed', String(on))
    }
  })
  const view0 = width > 0 ? diagramView(drawn.nodes, width) : undefined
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
  // A step has one card, but one row for each round it ran in.
  const anyRound = (id: string) => id.replace(/#\d+/g, '')
  const kindOf = new Map(drawn.nodes.map((n) => [anyRound(n.id), n.kind]))
  const rows: TraceRow[] = drawn.rows.map((r) => ({ ...r, icon: ICON[kindOf.get(anyRound(r.id)) ?? (r.depth > 0 ? 'check' : 'implement')] }))
  const events: OrchEvent[] = drawn.events.map((e) => ({ ...e, icon: EVENT_ICON[e.kind] }))
  return (
    <div className="ap-diagram" data-open={open} ref={frame} style={{ '--drawing': `${view0?.height ?? 0}px` } as CSSProperties}>
      {view0 ? <AgentOrchestration
        key={width}
        className="ap-diagram__kit"
        canvasClassName="ap-diagram__canvas"
        workflow="Every step of this task. Press a card for its details, drag to move the drawing."
        runId=""
        liveLabel={live ? 'Live' : statusOf(row).label}
        nodes={nodes}
        rootId={drawn.rootId}
        selectedId={null}
        onSelectNode={onChoose}
        statusLabels={STATUS_LABELS}
        defaultZoom={view0.zoom}
        defaultPan={view0.pan}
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
      /> : null}
    </div>
  )
}
