import { useId, useLayoutEffect, useMemo, useRef } from 'react'
import { ScrollArea } from 'aifactory-ui'
import type { Step, StepKind } from '@shared/domain'
import { Badge } from '@/components/Badge'
import { Card } from '@/components/Card'
import { KindGlyph } from '@/components/KindGlyph'
import { Menu } from '@/components/Menu'
import { layoutFlow, type FlowBadge, type FlowBox, type FlowEdge, type FlowNode } from '@/lib/flowLayout'
import { KIND_META, KIND_TONE } from '@/lib/steps'
import { useForEach } from '../forEachContext'
import { addStepItems } from '../steps/StepList'
import { useFlowDrag, type Drag, type FlowItemHandlers } from './useFlowDrag'
import './flow.css'

interface Props {
  steps: Step[]
  /** The step shown beside the diagram. */
  selected?: string
  /** Called with the step id when a node (or loop/group header) is clicked or activated with Enter / Space. */
  onSelect(stepId: string): void
  /** Reorder inside one list: the top level when `parentId` is null, else the body / children of that step. */
  onMove(parentId: string | null, from: number, to: number): void
  /** Append a new step of this kind at the top level. */
  onAdd(kind: StepKind): void
}

function pathData(points: readonly { x: number; y: number }[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ')
}

/** The lines: edges with their labels, and the bars where a parallel group forks and joins. Nothing here is interactive. */
function Edges({ edges, bars, markerId }: { edges: readonly FlowEdge[]; bars: readonly FlowNode[]; markerId: string }) {
  return (
    <>
      <defs>
        <marker id={markerId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" className="flow-arrow" />
        </marker>
      </defs>
      {edges.map((edge) => (
        <g key={edge.id} className={`flow-edge flow-edge--${edge.kind}`}>
          <path d={pathData(edge.points)} markerEnd={`url(#${markerId})`} />
          {edge.label && edge.labelAt ? (
            <text className="flow-edge__label" x={edge.labelAt.x} y={edge.labelAt.y}>
              {edge.label.map((line, i) => <tspan key={i} x={edge.labelAt?.x} dy={i === 0 ? 0 : 14}>{line}</tspan>)}
            </text>
          ) : null}
        </g>
      ))}
      {bars.map((bar) => <rect key={bar.id} className="flow-bar" x={bar.x} y={bar.y} width={bar.w} height={bar.h} rx={bar.h / 2} />)}
    </>
  )
}

function StepNode({ node, handlers, dragging, selected, onSelect }: { node: FlowNode; handlers: FlowItemHandlers | null; dragging: boolean; selected: boolean; onSelect(id: string): void }) {
  const kind = node.kind as StepKind
  const label = `${node.fullTitle}, ${KIND_META[kind].label} step${node.disabled ? ', skipped' : ''}${node.subtitle ? `. ${node.subtitle}` : ''}`
  return (
    <button
      type="button"
      className={`flow-node${node.disabled ? ' is-disabled' : ''}${dragging ? ' is-dragging' : ''}${selected ? ' is-selected' : ''}`}
      aria-current={selected ? 'true' : undefined}
      style={{ left: node.x, top: node.y, width: node.w, height: node.h }}
      data-tone={KIND_TONE[kind]}
      title={node.fullTitle}
      aria-label={`${label}. Press Enter to edit. Drag, or Alt with an arrow key, to move.`}
      {...(handlers ?? {})}
      onClick={handlers?.onClick ?? (() => node.stepId && onSelect(node.stepId))}
    >
      <span className="flow-node__glyph" aria-hidden="true"><KindGlyph kind={kind} size={15} /></span>
      <span className="flow-node__text">
        <span className="flow-node__title truncate">{node.title}</span>
        {node.subtitle ? <span className={`flow-node__sub truncate${kind === 'command' ? ' mono' : ''}`}>{node.subtitle}</span> : null}
      </span>
      {node.disabled ? <span className="flow-node__off">Skipped</span> : null}
    </button>
  )
}

/** A loop or a parallel group: a frame around its steps, and a header that opens it. */
function StepBox({ box, handlers, dragging, selected }: { box: FlowBox; handlers: FlowItemHandlers; dragging: boolean; selected: boolean }) {
  return (
    <div className={`flow-box flow-box--${box.kind}${box.disabled ? ' is-disabled' : ''}${dragging ? ' is-dragging' : ''}${selected ? ' is-selected' : ''}`} data-tone="structure" style={{ left: box.x, top: box.y, width: box.w, height: box.h }}>
      <Card className="flow-box__frame" aria-hidden="true" />
      <button
        type="button"
        className="flow-box__header"
        aria-current={selected ? 'true' : undefined}
        title={box.title}
        aria-label={`${box.title}, ${box.kind === 'loop' ? 'repeated steps' : 'steps at the same time'}: ${box.subtitle}. Press Enter to edit. Drag, or Alt with an arrow key, to move.`}
        {...handlers}
      >
        <span className="flow-box__title truncate">{box.title}</span>
        <span className="flow-box__sub truncate">{box.subtitle}</span>
      </button>
    </div>
  )
}

function Condition({ badge }: { badge: FlowBadge }) {
  return (
    <span className="flow-condition" style={{ left: badge.x, top: badge.y }} title={`Runs only when: ${badge.fullLabel}`} aria-hidden="true">
      <span className="flow-condition__diamond" />
      <span className="flow-condition__label">{badge.label}</span>
    </span>
  )
}

/**
 * The factory as a flow: steps in order, loops as frames with a back edge, parallel groups as branches between a fork and
 * a join, conditions as diamonds. The lines are one SVG; the steps are buttons laid over it at the positions `layoutFlow`
 * gives, so each is a real control: focusable, opened with Enter or Space, moved by dragging or by Alt with an arrow key.
 */
export function FlowView({ steps, selected, onSelect, onMove, onAdd }: Props) {
  const forEachOn = useForEach().enabled
  const layout = useMemo(() => layoutFlow(steps, { addSlot: true }), [steps])
  const markerId = useId().replace(/:/g, '')
  const stage = useRef<HTMLDivElement>(null)
  // Wider than its pane, it opens on its middle, where the flow runs, instead of on the edge of the widest group.
  useLayoutEffect(() => {
    const view = stage.current?.closest('[data-radix-scroll-area-viewport]')
    if (view) view.scrollLeft = (view.scrollWidth - view.clientWidth) / 2
  }, [])
  const { drag, handlers, marker } = useFlowDrag({ layout, steps, stage, onSelect, onMove })
  const description = `Flow of ${steps.length} top-level step${steps.length === 1 ? '' : 's'}. Each step is a button that opens it in the editor; drag it, or press Alt with an arrow key, to move it.`
  const draggingId = drag?.active ? drag.item.stepId : undefined
  const ghost: Drag | null = drag?.active ? drag : null

  return (
    <div className="flow">
      <ScrollArea orientation="both" maxHeight="none" className="flow__scroll">
        <div ref={stage} className={`flow__stage${drag?.active ? ' is-dragging' : ''}`} role="group" aria-label={description} style={{ width: layout.width, height: layout.height }}>
          <svg className="flow__svg" width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`} aria-hidden="true">
            <Edges edges={layout.edges} bars={layout.nodes.filter((n) => n.kind === 'fork' || n.kind === 'join')} markerId={markerId} />
            {marker ? <line className="flow-drop" x1={marker.x1} y1={marker.y1} x2={marker.x2} y2={marker.y2} /> : null}
          </svg>
          {layout.boxes.map((box) => (
            <StepBox key={box.id} box={box} handlers={handlers({ stepId: box.stepId, parentId: null, index: box.index, title: box.title, rect: box })} dragging={draggingId === box.stepId} selected={selected === box.stepId} />
          ))}
          {layout.nodes.map((node) => {
            if (node.kind === 'start' || node.kind === 'end') {
              return (
                <span key={node.id} className="flow-terminal" style={{ left: node.x, top: node.y, width: node.w, height: node.h }} aria-hidden="true">
                  <Badge tone="neutral">{node.title}</Badge>
                </span>
              )
            }
            if (node.kind === 'fork' || node.kind === 'join') return null
            const item = node.stepId !== undefined && node.index !== undefined ? { stepId: node.stepId, parentId: node.parentId ?? null, index: node.index, title: node.fullTitle, rect: node } : null
            return <StepNode key={node.id} node={node} handlers={item ? handlers(item) : null} dragging={draggingId === node.stepId} selected={selected !== undefined && selected === node.stepId} onSelect={onSelect} />
          })}
          {layout.badges.map((badge) => <Condition key={badge.id} badge={badge} />)}
          {ghost ? (
            <div className="flow-ghost" aria-hidden="true" style={{ left: ghost.item.rect.x, top: ghost.item.rect.y, width: Math.min(ghost.item.rect.w, 232), height: Math.min(ghost.item.rect.h, 52), transform: `translate(${ghost.dx}px, ${ghost.dy}px)` }}>
              <span className="truncate">{ghost.item.title}</span>
            </div>
          ) : null}
          {layout.addSlot ? (
            <div className="flow-add" style={{ left: layout.addSlot.x, top: layout.addSlot.y, width: layout.addSlot.w, height: layout.addSlot.h }}>
              <Menu label="Add step" icon="plus" variant="ghost" items={addStepItems(onAdd, undefined, forEachOn)} />
            </div>
          ) : null}
        </div>
      </ScrollArea>
      <ul className="flow__legend" aria-label="Legend">
        <li><span className="flow__swatch flow__swatch--command" /> Runs on this computer</li>
        <li><span className="flow__swatch flow__swatch--loop" /> Repeats</li>
        <li><span className="flow__swatch flow__swatch--diamond" /> Runs only when…</li>
        <li><span className="flow__swatch flow__swatch--off" /> Skipped</li>
      </ul>
    </div>
  )
}
