import { useId, useMemo, type KeyboardEvent } from 'react'
import type { Step, StepKind } from '@shared/domain'
import { layoutFlow, type FlowBadge, type FlowBox, type FlowEdge, type FlowNode } from '@/lib/flowLayout'
import { KIND_META } from '@/lib/steps'

interface Props {
  steps: Step[]
  /** Called with the step id when a node (or loop/group header) is clicked or activated with Enter / Space. */
  onSelect(stepId: string): void
}

/** Same hue per kind as the badges in the step list. */
const KIND_CLASS: Record<StepKind, string> = {
  plan: 'info',
  generate: 'accent',
  review: 'warning',
  refine: 'accent',
  test: 'success',
  document: 'neutral',
  custom: 'neutral',
  loop: 'info',
  command: 'command',
  parallel: 'info',
  'pull-request': 'success',
  device: 'command'
}

const ICON_PATHS: Partial<Record<StepKind, string>> = {
  command: 'm7 9 3 3-3 3M13 15h4',
  device: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2',
  'pull-request': 'M7 4v16M17 20V10a4 4 0 0 0-4-4h-3M13 3l-3 3 3 3',
  generate: 'M11 3l1.8 5.2L18 10l-5.2 1.8L11 17l-1.8-5.2L4 10l5.2-1.8L11 3z',
  plan: 'M8 6h12M8 12h12M8 18h12M4 6v.01M4 12v.01M4 18v.01',
  review: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  refine: 'M4 20h4L19 9l-4-4L4 16v4z',
  test: 'm5 12.5 4.5 4.5L19 7.5',
  document: 'M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z',
  custom: 'M12 5v14M5 12h14'
}

function pathData(points: readonly { x: number; y: number }[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ')
}

function activate(event: KeyboardEvent, run: () => void): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    run()
  }
}

function Node({ node, onSelect }: { node: FlowNode; onSelect(id: string): void }) {
  if (node.kind === 'start' || node.kind === 'end') {
    return (
      <g className="flow-terminal" aria-hidden="true">
        <rect x={node.x} y={node.y} width={node.w} height={node.h} rx={node.h / 2} />
        <text x={node.x + node.w / 2} y={node.y + node.h / 2} textAnchor="middle" dominantBaseline="central">{node.title}</text>
      </g>
    )
  }
  if (node.kind === 'fork' || node.kind === 'join') {
    return <rect className="flow-bar" x={node.x} y={node.y} width={node.w} height={node.h} rx={node.h / 2} aria-hidden="true" />
  }
  const kind = node.kind
  const label = `${node.fullTitle}, ${KIND_META[kind].label} step${node.disabled ? ', skipped' : ''}${node.subtitle ? `. ${node.subtitle}` : ''}`
  const select = (): void => {
    if (node.stepId) onSelect(node.stepId)
  }
  return (
    <g
      className={`flow-node flow-node--${KIND_CLASS[kind]}${node.disabled ? ' is-disabled' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`${label}. Press Enter to edit.`}
      onClick={select}
      onKeyDown={(e) => activate(e, select)}
    >
      <title>{node.fullTitle}</title>
      <rect className="flow-node__body" x={node.x} y={node.y} width={node.w} height={node.h} rx={8} />
      <rect className="flow-node__stripe" x={node.x} y={node.y} width={5} height={node.h} rx={2} />
      <svg x={node.x + 14} y={node.y + 10} width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" className="flow-node__icon">
        <path d={ICON_PATHS[kind] ?? 'M12 5v14M5 12h14'} />
      </svg>
      <text className="flow-node__title" x={node.x + 38} y={node.y + 21}>{node.title}</text>
      <text className={`flow-node__sub${kind === 'command' ? ' is-mono' : ''}`} x={node.x + 38} y={node.y + 39}>{node.subtitle}</text>
      {node.disabled ? <text className="flow-node__off" x={node.x + node.w - 10} y={node.y + 16} textAnchor="end">skipped</text> : null}
    </g>
  )
}

function Box({ box, onSelect }: { box: FlowBox; onSelect(id: string): void }) {
  const select = (): void => onSelect(box.stepId)
  return (
    <g className={`flow-box flow-box--${box.kind}${box.disabled ? ' is-disabled' : ''}`}>
      <rect className="flow-box__frame" x={box.x} y={box.y} width={box.w} height={box.h} rx={12} />
      <g
        className="flow-box__header"
        role="button"
        tabIndex={0}
        aria-label={`${box.title}, ${box.kind === 'loop' ? 'loop' : 'parallel group'}: ${box.subtitle}. Press Enter to edit.`}
        onClick={select}
        onKeyDown={(e) => activate(e, select)}
      >
        <title>{box.title}</title>
        <rect x={box.x + 6} y={box.y + 5} width={Math.max(60, box.w - 12)} height={20} rx={6} className="flow-box__hit" />
        <text x={box.x + 14} y={box.y + 19} className="flow-box__title">{box.title.length > 28 ? `${box.title.slice(0, 27)}…` : box.title}</text>
        <text x={box.x + box.w - 14} y={box.y + 19} textAnchor="end" className="flow-box__sub">{box.subtitle}</text>
      </g>
    </g>
  )
}

function Edge({ edge, markerId }: { edge: FlowEdge; markerId: string }) {
  return (
    <g className={`flow-edge flow-edge--${edge.kind}`} aria-hidden="true">
      <path d={pathData(edge.points)} markerEnd={`url(#${markerId})`} />
      {edge.label && edge.labelAt ? (
        <text className="flow-edge__label" x={edge.labelAt.x} y={edge.labelAt.y}>
          {edge.label.map((line, i) => <tspan key={i} x={edge.labelAt?.x} dy={i === 0 ? 0 : 14}>{line}</tspan>)}
        </text>
      ) : null}
    </g>
  )
}

function Badge({ badge }: { badge: FlowBadge }) {
  return (
    <g className="flow-condition" aria-hidden="true">
      <title>{`Runs only when: ${badge.fullLabel}`}</title>
      <path d={`M${badge.x} ${badge.y - 8} L${badge.x + 8} ${badge.y} L${badge.x} ${badge.y + 8} L${badge.x - 8} ${badge.y} Z`} className="flow-condition__diamond" />
      <text x={badge.x + 14} y={badge.y} dominantBaseline="central" className="flow-condition__label">{badge.label}</text>
    </g>
  )
}

/**
 * Read-only SVG view of a factory: steps in order, loops as boxes with a back edge, parallel groups as
 * branches between a fork and a join, conditions as diamonds. Every step is a focusable button that selects
 * it in the editor. The container scrolls, so long titles and many steps never squash the drawing.
 */
export function FlowGraph({ steps, onSelect }: Props) {
  const layout = useMemo(() => layoutFlow(steps), [steps])
  const markerId = useId().replace(/:/g, '')
  const description = `Flow of ${steps.length} top-level step${steps.length === 1 ? '' : 's'}. Each step is a button that opens it in the editor.`

  return (
    <div className="flow" tabIndex={-1}>
      <div className="flow__scroll">
        <svg
          className="flow__svg"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          role="group"
          aria-label={description}
        >
          <defs>
            <marker id={markerId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" className="flow-arrow" />
            </marker>
          </defs>
          {layout.boxes.map((box) => <Box key={box.id} box={box} onSelect={onSelect} />)}
          {layout.edges.map((edge) => <Edge key={edge.id} edge={edge} markerId={markerId} />)}
          {layout.nodes.map((node) => <Node key={node.id} node={node} onSelect={onSelect} />)}
          {layout.badges.map((badge) => <Badge key={badge.id} badge={badge} />)}
        </svg>
      </div>
      <ul className="flow__legend" aria-label="Legend">
        <li><span className="flow__swatch flow__swatch--model" /> Model step</li>
        <li><span className="flow__swatch flow__swatch--command" /> Command (shell)</li>
        <li><span className="flow__swatch flow__swatch--loop" /> Loop with back edge</li>
        <li><span className="flow__swatch flow__swatch--diamond" /> Runs only when…</li>
        <li><span className="flow__swatch flow__swatch--off" /> Skipped</li>
      </ul>
    </div>
  )
}
