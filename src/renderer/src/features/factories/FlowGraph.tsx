import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { useForEach } from './forEachContext'
import type { Step, StepKind } from '@shared/domain'
import { Icon } from '@/components/Icon'
import { Menu } from '@/components/Menu'
import { KIND_ICON } from '@/lib/kindIcons'
import { dropIndex, dropMarker, flowSiblings, layoutFlow, type FlowBadge, type FlowBox, type FlowEdge, type FlowNode, type FlowRect } from '@/lib/flowLayout'
import { KIND_META, KIND_TONE } from '@/lib/steps'
import { addStepItems } from './StepsEditor'

interface Props {
  steps: Step[]
  /** Called with the step id when a node (or loop/group header) is clicked or activated with Enter / Space. */
  onSelect(stepId: string): void
  /** Reorder inside one list: the top level when `parentId` is null, else the body / children of that step. */
  onMove(parentId: string | null, from: number, to: number): void
  /** Append a new step of this kind at the top level. */
  onAdd(kind: StepKind): void
}

/** What the drag handlers need to know about the item they are attached to. */
interface Item {
  stepId: string
  parentId: string | null
  index: number
  title: string
  rect: FlowRect
}

interface Drag {
  item: Item
  startX: number
  startY: number
  dx: number
  dy: number
  /** False until the pointer has moved a few pixels, so a plain click still opens the step. */
  active: boolean
  target: number
}

interface DragApi {
  drag: Drag | null
  props(item: Item): {
    onPointerDown(e: PointerEvent<SVGGElement>): void
    onPointerMove(e: PointerEvent<SVGGElement>): void
    onPointerUp(e: PointerEvent<SVGGElement>): void
    onPointerCancel(): void
    onClick(): void
    onKeyDown(e: KeyboardEvent<SVGGElement>): void
  }
}

const DRAG_THRESHOLD = 4

/** Sizes of the drawing, in the graph's own units (pixels of the SVG). */
const NODE_RADIUS = 8
const STRIPE_WIDTH = 5
const STRIPE_RADIUS = 2
const ICON_SIZE = 16
const ICON_X = 14
const ICON_Y = 10
const TEXT_X = 38
const TITLE_Y = 21
const SUBTITLE_Y = 39
const SKIPPED_INSET = 10
const SKIPPED_Y = 16
const BOX_RADIUS = 12
const BOX_HEADER_INSET = 6
const BOX_HEADER_TOP = 5
const BOX_HEADER_MIN_WIDTH = 60
const BOX_HEADER_HEIGHT = 20
const BOX_HEADER_RADIUS = 6
const BOX_TEXT_INSET = 14
const BOX_TEXT_Y = 19
const BOX_TITLE_MAX = 28
const EDGE_LABEL_LINE = 14
const BADGE_HALF = 8
const BADGE_TEXT_X = 14
const GHOST_MAX_WIDTH = 232
const GHOST_MAX_HEIGHT = 52
const GHOST_TEXT_Y = 26
const GHOST_TITLE_MAX = 26
const ARROW_PATH = 'M0 0 L10 5 L0 10 z'

function pathData(points: readonly { x: number; y: number }[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ')
}

function activate(event: KeyboardEvent, run: () => void): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    run()
  }
}

function Node({ node, onSelect, dnd }: { node: FlowNode; onSelect(id: string): void; dnd: DragApi }) {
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
  const handlers = node.stepId !== undefined && node.index !== undefined
    ? dnd.props({ stepId: node.stepId, parentId: node.parentId ?? null, index: node.index, title: node.fullTitle, rect: node })
    : null
  const dragging = dnd.drag?.active === true && dnd.drag.item.stepId === node.stepId
  return (
    <g
      className={`flow-node${node.disabled ? ' is-disabled' : ''}${dragging ? ' is-dragging' : ''}`}
      data-tone={KIND_TONE[kind]}
      role="button"
      tabIndex={0}
      aria-label={`${label}. Press Enter to edit. Drag, or Alt with an arrow key, to move.`}
      {...(handlers ?? {})}
      onClick={handlers?.onClick ?? select}
      onKeyDown={(e) => {
        handlers?.onKeyDown(e)
        if (!e.defaultPrevented) activate(e, select)
      }}
    >
      <title>{node.fullTitle}</title>
      <rect className="flow-node__body" x={node.x} y={node.y} width={node.w} height={node.h} rx={NODE_RADIUS} />
      <rect className="flow-node__stripe" x={node.x} y={node.y} width={STRIPE_WIDTH} height={node.h} rx={STRIPE_RADIUS} />
      <Icon name={KIND_ICON[kind]} x={node.x + ICON_X} y={node.y + ICON_Y} size={ICON_SIZE} className="flow-node__icon" />
      <text className="flow-node__title" x={node.x + TEXT_X} y={node.y + TITLE_Y}>{node.title}</text>
      <text className={`flow-node__sub${kind === 'command' ? ' is-mono' : ''}`} x={node.x + TEXT_X} y={node.y + SUBTITLE_Y}>{node.subtitle}</text>
      {node.disabled ? <text className="flow-node__off" x={node.x + node.w - SKIPPED_INSET} y={node.y + SKIPPED_Y} textAnchor="end">skipped</text> : null}
    </g>
  )
}

function Box({ box, onSelect, dnd }: { box: FlowBox; onSelect(id: string): void; dnd: DragApi }) {
  const select = (): void => onSelect(box.stepId)
  const handlers = dnd.props({ stepId: box.stepId, parentId: null, index: box.index, title: box.title, rect: box })
  const dragging = dnd.drag?.active === true && dnd.drag.item.stepId === box.stepId
  return (
    <g className={`flow-box flow-box--${box.kind}${box.disabled ? ' is-disabled' : ''}${dragging ? ' is-dragging' : ''}`} data-tone="structure">
      <rect className="flow-box__frame" x={box.x} y={box.y} width={box.w} height={box.h} rx={BOX_RADIUS} />
      <g
        className="flow-box__header"
        role="button"
        tabIndex={0}
        aria-label={`${box.title}, ${box.kind === 'loop' ? 'loop' : 'parallel group'}: ${box.subtitle}. Press Enter to edit. Drag, or Alt with an arrow key, to move.`}
        {...handlers}
        onKeyDown={(e) => {
          handlers.onKeyDown(e)
          if (!e.defaultPrevented) activate(e, select)
        }}
      >
        <title>{box.title}</title>
        <rect x={box.x + BOX_HEADER_INSET} y={box.y + BOX_HEADER_TOP} width={Math.max(BOX_HEADER_MIN_WIDTH, box.w - 2 * BOX_HEADER_INSET)} height={BOX_HEADER_HEIGHT} rx={BOX_HEADER_RADIUS} className="flow-box__hit" />
        <text x={box.x + BOX_TEXT_INSET} y={box.y + BOX_TEXT_Y} className="flow-box__title">{box.title.length > BOX_TITLE_MAX ? `${box.title.slice(0, BOX_TITLE_MAX - 1)}…` : box.title}</text>
        <text x={box.x + box.w - BOX_TEXT_INSET} y={box.y + BOX_TEXT_Y} textAnchor="end" className="flow-box__sub">{box.subtitle}</text>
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
          {edge.label.map((line, i) => <tspan key={i} x={edge.labelAt?.x} dy={i === 0 ? 0 : EDGE_LABEL_LINE}>{line}</tspan>)}
        </text>
      ) : null}
    </g>
  )
}

function Badge({ badge }: { badge: FlowBadge }) {
  return (
    <g className="flow-condition" aria-hidden="true">
      <title>{`Runs only when: ${badge.fullLabel}`}</title>
      <path d={`M${badge.x} ${badge.y - BADGE_HALF} L${badge.x + BADGE_HALF} ${badge.y} L${badge.x} ${badge.y + BADGE_HALF} L${badge.x - BADGE_HALF} ${badge.y} Z`} className="flow-condition__diamond" />
      <text x={badge.x + BADGE_TEXT_X} y={badge.y} dominantBaseline="central" className="flow-condition__label">{badge.label}</text>
    </g>
  )
}

/**
 * SVG view of a factory: steps in order, loops as boxes with a back edge, parallel groups as branches between
 * a fork and a join, conditions as diamonds. Every step is a focusable button that selects it in the editor, and
 * can be dragged (or moved with Alt + arrow keys) within its own list. An "Add step" control sits before End.
 * The container scrolls, so long titles and many steps never squash the drawing.
 */
export function FlowGraph({ steps, onSelect, onMove, onAdd }: Props) {
  const forEachOn = useForEach().enabled
  const layout = useMemo(() => layoutFlow(steps, { addSlot: true }), [steps])
  const markerId = useId().replace(/:/g, '')
  const svgRef = useRef<SVGSVGElement>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const justDragged = useRef(false)
  const description = `Flow of ${steps.length} top-level step${steps.length === 1 ? '' : 's'}. Each step is a button that opens it in the editor; drag it, or press Alt with an arrow key, to move it.`

  const kindOf = (parentId: string | null): 'parallel' | 'list' => (parentId !== null && steps.find((s) => s.id === parentId)?.kind === 'parallel' ? 'parallel' : 'list')

  // Escape cancels a drag in progress.
  const dragging = drag?.active === true
  useEffect(() => {
    if (!dragging) return
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      justDragged.current = true
      setDrag(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [dragging])

  const move = (parentId: string | null, from: number, to: number, focused: SVGElement | null): void => {
    onMove(parentId, from, to)
    // Reordering moves DOM nodes, which drops focus; put it back.
    requestAnimationFrame(() => {
      if (focused?.isConnected && document.activeElement !== focused) focused.focus()
    })
  }

  const dnd: DragApi = {
    drag,
    props: (item) => ({
      onPointerDown: (e) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        setDrag({ item, startX: e.clientX, startY: e.clientY, dx: 0, dy: 0, active: false, target: item.index })
      },
      onPointerMove: (e) => {
        if (!drag || drag.item.stepId !== item.stepId) return
        const dx = e.clientX - drag.startX
        const dy = e.clientY - drag.startY
        if (!drag.active && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
        const box = svgRef.current?.getBoundingClientRect()
        const siblings = flowSiblings(layout, item.parentId)
        const horizontal = kindOf(item.parentId) === 'parallel'
        const pointer = box ? (horizontal ? e.clientX - box.left : e.clientY - box.top) : 0
        const centres = siblings.map((r) => (horizontal ? r.x + r.w / 2 : r.y + r.h / 2))
        setDrag({ ...drag, dx, dy, active: true, target: dropIndex(centres, pointer, item.index) })
      },
      onPointerUp: (e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
        const current = drag
        setDrag(null)
        if (!current?.active) return
        // The click that follows a drag must not open the step.
        justDragged.current = true
        setTimeout(() => {
          justDragged.current = false
        }, 0)
        if (current.target !== current.item.index) move(item.parentId, item.index, current.target, e.currentTarget)
      },
      onPointerCancel: () => setDrag(null),
      onClick: () => {
        if (justDragged.current) {
          justDragged.current = false
          return
        }
        onSelect(item.stepId)
      },
      onKeyDown: (e) => {
        if (!e.altKey) return
        const horizontal = kindOf(item.parentId) === 'parallel'
        const delta = e.key === (horizontal ? 'ArrowLeft' : 'ArrowUp') ? -1 : e.key === (horizontal ? 'ArrowRight' : 'ArrowDown') ? 1 : 0
        if (delta === 0) return
        e.preventDefault()
        const count = flowSiblings(layout, item.parentId).length
        const to = item.index + delta
        if (to >= 0 && to < count) move(item.parentId, item.index, to, e.currentTarget)
      }
    })
  }

  const marker = (() => {
    if (!drag?.active || drag.target === drag.item.index) return null
    const siblings = flowSiblings(layout, drag.item.parentId)
    return dropMarker(siblings, drag.item.index, drag.target, kindOf(drag.item.parentId) === 'parallel' ? 'x' : 'y')
  })()
  const ghost = drag?.active ? drag.item : null

  return (
    <div className="flow" tabIndex={-1}>
      <div className="flow__scroll">
        <div className="flow__stage" style={{ width: layout.width, height: layout.height }}>
          <svg
            ref={svgRef}
            className={`flow__svg${drag?.active ? ' is-dragging' : ''}`}
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            role="group"
            aria-label={description}
          >
            <defs>
              <marker id={markerId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d={ARROW_PATH} className="flow-arrow" />
              </marker>
            </defs>
            {layout.boxes.map((box) => <Box key={box.id} box={box} onSelect={onSelect} dnd={dnd} />)}
            {layout.edges.map((edge) => <Edge key={edge.id} edge={edge} markerId={markerId} />)}
            {layout.nodes.map((node) => <Node key={node.id} node={node} onSelect={onSelect} dnd={dnd} />)}
            {layout.badges.map((badge) => <Badge key={badge.id} badge={badge} />)}
            {marker ? <line className="flow-drop" x1={marker.x1} y1={marker.y1} x2={marker.x2} y2={marker.y2} aria-hidden="true" /> : null}
            {ghost && drag ? (
              <g className="flow-ghost" aria-hidden="true" transform={`translate(${drag.dx} ${drag.dy})`}>
                <rect x={ghost.rect.x} y={ghost.rect.y} width={Math.min(ghost.rect.w, GHOST_MAX_WIDTH)} height={Math.min(ghost.rect.h, GHOST_MAX_HEIGHT)} rx={NODE_RADIUS} />
                <text x={ghost.rect.x + BOX_TEXT_INSET} y={ghost.rect.y + GHOST_TEXT_Y} dominantBaseline="central">{ghost.title.length > GHOST_TITLE_MAX ? `${ghost.title.slice(0, GHOST_TITLE_MAX - 1)}…` : ghost.title}</text>
              </g>
            ) : null}
          </svg>
          {layout.addSlot ? (
            <div className="flow-add" style={{ left: layout.addSlot.x, top: layout.addSlot.y, width: layout.addSlot.w, height: layout.addSlot.h }}>
              <Menu label="Add step" icon="plus" variant="ghost" items={addStepItems(onAdd, undefined, forEachOn)} />
            </div>
          ) : null}
        </div>
      </div>
      <ul className="flow__legend" aria-label="Legend">
        <li><span className="flow__swatch flow__swatch--model" /> Model step</li>
        <li><span className="flow__swatch flow__swatch--command" /> Command or device</li>
        <li><span className="flow__swatch flow__swatch--pr" /> Pull request</li>
        <li><span className="flow__swatch flow__swatch--loop" /> Loop or for each, with back edge</li>
        <li><span className="flow__swatch flow__swatch--parallel" /> Parallel group</li>
        <li><span className="flow__swatch flow__swatch--diamond" /> Runs only when…</li>
        <li><span className="flow__swatch flow__swatch--off" /> Skipped</li>
      </ul>
    </div>
  )
}
