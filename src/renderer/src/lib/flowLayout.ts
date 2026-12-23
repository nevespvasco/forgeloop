import type { Step, StepKind } from '@shared/domain'
import { appPlatformsOf, appRunOf, describeTarget } from '@shared/domain-helpers'
import { describeCondition } from './condition'

/**
 * Pure layout for the read-only flow graph of a factory. Nothing here touches the DOM: it turns steps into
 * boxes, nodes and polylines in a fixed coordinate space that the SVG view draws as-is.
 *
 *  - The main flow runs top to bottom through a single centre line.
 *  - A loop is a box around its body with a back edge on the right (labelled with iterations / stop text).
 *  - A parallel group is a fork bar, one branch per child side by side, and a join bar.
 *  - A step with a `when` condition gets a small diamond (and label) on its incoming edge.
 */

export const FLOW = {
  nodeW: 232,
  nodeH: 52,
  addH: 40,
  gapY: 46,
  pad: 28,
  branchW: 188,
  branchGap: 22,
  boxPad: 16,
  headerH: 28,
  /** Room to the right of a loop body for the back edge and its label. */
  backMargin: 112,
  bar: 8,
  terminal: { w: 64, h: 24 }
} as const

export interface Pt {
  x: number
  y: number
}

export interface FlowNode {
  id: string
  /** Id of the step this node represents; undefined for Start / End. */
  stepId?: string
  kind: StepKind | 'start' | 'end' | 'fork' | 'join'
  title: string
  subtitle?: string
  x: number
  y: number
  w: number
  h: number
  disabled: boolean
  /** Clickable (selects the step in the editor). */
  selectable: boolean
  /** Full text for the tooltip / accessible name. */
  fullTitle: string
  /** Step nodes only: id of the loop / parallel step that owns this one, or null at the top level. */
  parentId?: string | null
  /** Step nodes only: position within its list (the siblings it can be reordered among). */
  index?: number
}

export interface FlowEdge {
  id: string
  points: Pt[]
  kind: 'flow' | 'fork' | 'join' | 'back'
  /** Back edges: text drawn next to the edge. */
  label?: string[]
  labelAt?: Pt
  arrow: boolean
}

export interface FlowBox {
  id: string
  stepId: string
  kind: 'loop' | 'parallel'
  title: string
  subtitle: string
  x: number
  y: number
  w: number
  h: number
  disabled: boolean
  /** Always null (containers do not nest) and the position in the top-level list. */
  parentId: null
  index: number
}

export interface FlowBadge {
  id: string
  stepId: string
  /** Diamond centre. */
  x: number
  y: number
  label: string
  fullLabel: string
  /** Where the label starts, to the right of the diamond. */
  maxChars: number
}

export interface FlowLayout {
  width: number
  height: number
  nodes: FlowNode[]
  edges: FlowEdge[]
  boxes: FlowBox[]
  badges: FlowBadge[]
  /** Where the "Add step" control sits (before End), when asked for with `addSlot`. */
  addSlot?: FlowRect
}

export interface FlowRect {
  x: number
  y: number
  w: number
  h: number
}

export interface FlowOptions {
  /** Reserve a slot for an "Add step" control between the last step and End. */
  addSlot?: boolean
}

export interface FlowSibling extends FlowRect {
  stepId: string
  index: number
}

/** The nodes / boxes that share one list (top level when `parentId` is null), in list order. */
export function flowSiblings(layout: FlowLayout, parentId: string | null): FlowSibling[] {
  const out: FlowSibling[] = []
  for (const n of layout.nodes) {
    if (n.stepId !== undefined && n.parentId === parentId && n.index !== undefined) out.push({ stepId: n.stepId, index: n.index, x: n.x, y: n.y, w: n.w, h: n.h })
  }
  if (parentId === null) for (const b of layout.boxes) out.push({ stepId: b.stepId, index: b.index, x: b.x, y: b.y, w: b.w, h: b.h })
  return out.sort((a, b) => a.index - b.index)
}

/**
 * Where a dragged item lands: the number of the *other* siblings whose centre is before the pointer. That is
 * its index in the list once it has been taken out and put back, so it can go straight to `moveItem(list, from, to)`.
 */
export function dropIndex(centres: readonly number[], pointer: number, from: number): number {
  let before = 0
  centres.forEach((c, i) => {
    if (i !== from && c < pointer) before++
  })
  return before
}

/** The insertion line for a drop at `to`: across the list for a vertical axis, down for a horizontal one. */
export function dropMarker(rects: readonly FlowRect[], from: number, to: number, axis: 'x' | 'y'): { x1: number; y1: number; x2: number; y2: number } | null {
  const others = rects.filter((_, i) => i !== from)
  const dragged = rects[from]
  const last = others[others.length - 1]
  if (!dragged || !last) return null
  const next = others[to]
  if (axis === 'y') {
    const y = next ? next.y - FLOW.gapY / 2 : last.y + last.h + FLOW.gapY / 2
    return { x1: dragged.x, y1: y, x2: dragged.x + dragged.w, y2: y }
  }
  const x = next ? next.x - FLOW.branchGap / 2 : last.x + last.w + FLOW.branchGap / 2
  return { x1: x, y1: dragged.y, x2: x, y2: dragged.y + dragged.h }
}

export function truncateText(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, Math.max(1, max - 1)).trimEnd()}…` : flat
}

const KIND_LABEL: Record<StepKind, string> = {
  plan: 'Plan',
  generate: 'Generate',
  review: 'Review',
  refine: 'Refine',
  test: 'Test',
  document: 'Document',
  custom: 'Custom',
  loop: 'Loop',
  command: 'Command',
  parallel: 'Parallel',
  'pull-request': 'Pull request',
  device: 'Device',
  quality: 'Code quality',
  'for-each': 'For each item',
  route: 'Route'
}

interface Block {
  /** Width of the block itself. */
  width: number
  /** How far it extends left of the common centre line. */
  left: number
  /** Lay out with its top at `y`, on the centre line `cx`. */
  place(cx: number, y: number): Placed
}

interface Placed {
  entry: Pt
  exit: Pt
  bottom: number
}

export function layoutFlow(steps: readonly Step[], options: FlowOptions = {}): FlowLayout {
  const nodes: FlowNode[] = []
  const edges: FlowEdge[] = []
  const boxes: FlowBox[] = []
  const badges: FlowBadge[] = []
  let edgeSeq = 0
  const edge = (points: Pt[], kind: FlowEdge['kind'], extra: Partial<FlowEdge> = {}): void => {
    edges.push({ id: `e${edgeSeq++}`, points, kind, arrow: true, ...extra })
  }

  const labelOfSource = (source: string): string => {
    const found = steps.flatMap((s) => [s, ...(s.steps ?? [])]).find((s) => s.id === source)
    return found ? found.title : source
  }

  const stepNode = (step: Step, cx: number, y: number, w: number, disabled: boolean, parentId: string | null, index: number): FlowNode => {
    const subtitle =
      step.kind === 'command'
        ? `$ ${truncateText((step.command ?? '').split('\n')[0] ?? '', 30) || '(no command)'}`
        : step.kind === 'pull-request'
          ? `Pull request · asks first${step.pullRequest?.writer === 'model' ? ' · model writes it' : ''}`
          : step.kind === 'quality'
            ? 'Code quality · asks first'
            : step.kind === 'device'
            ? runAppSubtitle(step)
            : `${KIND_LABEL[step.kind]}${step.gate !== 'none' ? ` · ${step.gate === 'before' ? 'asks before it runs' : 'stops after the answer'}` : ''}`
    return {
      id: `n:${step.id}`,
      stepId: step.id,
      kind: step.kind,
      title: truncateText(step.title, w >= FLOW.nodeW ? 26 : 20),
      subtitle,
      x: cx - w / 2,
      y,
      w,
      h: FLOW.nodeH,
      disabled,
      selectable: true,
      fullTitle: step.title,
      parentId,
      index
    }
  }

  const addBadge = (step: Step, cx: number, y: number, maxChars: number): void => {
    if (!step.when) return
    const full = describeCondition(step.when, labelOfSource)
    badges.push({ id: `b:${step.id}`, stepId: step.id, x: cx, y, label: truncateText(full, maxChars), fullLabel: full, maxChars })
  }

  const leafBlock = (step: Step, index: number): Block => ({
    width: FLOW.nodeW,
    left: FLOW.nodeW / 2,
    place: (cx, y) => {
      const node = stepNode(step, cx, y, FLOW.nodeW, step.disabled, null, index)
      nodes.push(node)
      addBadge(step, cx, y - FLOW.gapY / 2, 34)
      return { entry: { x: cx, y }, exit: { x: cx, y: y + node.h }, bottom: y + node.h }
    }
  })

  const loopBlock = (step: Step, topIndex: number): Block => {
    const body = step.steps ?? []
    const width = FLOW.nodeW + 2 * FLOW.boxPad + FLOW.backMargin
    return {
      width,
      left: FLOW.nodeW / 2 + FLOW.boxPad,
      place: (cx, y) => {
        const left = cx - FLOW.nodeW / 2 - FLOW.boxPad
        const subtitle = step.kind === 'for-each' ? `each item · ${step.forEach?.concurrency ?? 3} at a time` : `up to ${step.maxIterations ?? 3}×${step.stopWhen ? ` · until “${truncateText(step.stopWhen, 16)}”` : step.stopWhenJudged ? ' · until the AI says yes' : ''}`
        let cursor = y + FLOW.headerH + 24
        const bodyNodes: FlowNode[] = []
        const innerGap = 34
        if (body.length === 0) cursor += 30
        body.forEach((child, i) => {
          const node = stepNode(child, cx, cursor, FLOW.nodeW, step.disabled || child.disabled, step.id, i)
          nodes.push(node)
          addBadge(child, cx, cursor - 13, 30)
          if (i > 0) {
            const prev = bodyNodes[i - 1] as FlowNode
            edge([{ x: cx, y: prev.y + prev.h }, { x: cx, y: cursor }], 'flow')
          }
          bodyNodes.push(node)
          cursor += node.h + innerGap
        })
        const bottomOfBody = body.length > 0 ? cursor - innerGap : cursor
        const boxBottom = bottomOfBody + FLOW.boxPad
        boxes.push({
          id: `box:${step.id}`,
          stepId: step.id,
          kind: 'loop',
          title: step.title,
          subtitle,
          x: left,
          y,
          w: width,
          h: boxBottom - y,
          disabled: step.disabled,
          parentId: null,
          index: topIndex
        })
        const first = bodyNodes[0]
        const last = bodyNodes[bodyNodes.length - 1]
        if (first && last) {
          const right = cx + FLOW.nodeW / 2
          const farX = right + 30
          const startY = last.y + last.h * 0.7
          const endY = first.y + first.h * 0.3
          edge(
            [{ x: right, y: startY }, { x: farX, y: startY }, { x: farX, y: endY }, { x: right, y: endY }],
            'back',
            {
              label: [`up to ${step.maxIterations ?? 3}×`, ...(step.stopWhen ? [`stop: ${truncateText(step.stopWhen, 14)}`] : step.stopWhenJudged ? ['stop: AI'] : [])],
              labelAt: { x: farX + 8, y: (startY + endY) / 2 - (step.stopWhen || step.stopWhenJudged ? 4 : 0) }
            }
          )
        }
        const entryY = first ? first.y : y
        const exitY = last ? last.y + last.h : boxBottom
        return { entry: { x: cx, y: entryY }, exit: { x: cx, y: exitY }, bottom: boxBottom }
      }
    }
  }

  const parallelBlock = (step: Step, topIndex: number): Block => {
    const children = step.steps ?? []
    const n = Math.max(1, children.length)
    const width = n * FLOW.branchW + (n - 1) * FLOW.branchGap + 2 * FLOW.boxPad
    return {
      width,
      left: width / 2,
      place: (cx, y) => {
        const forkY = y + FLOW.headerH + 8
        const childY = forkY + FLOW.bar + 40
        const rowW = n * FLOW.branchW + (n - 1) * FLOW.branchGap
        const rowLeft = cx - rowW / 2
        const centers = Array.from({ length: n }, (_, i) => rowLeft + FLOW.branchW / 2 + i * (FLOW.branchW + FLOW.branchGap))
        const barLeft = (centers[0] as number) - 16
        const barRight = (centers[n - 1] as number) + 16
        const disabled = step.disabled
        nodes.push({
          id: `fork:${step.id}`,
          kind: 'fork',
          title: '',
          x: barLeft,
          y: forkY,
          w: barRight - barLeft,
          h: FLOW.bar,
          disabled,
          selectable: false,
          fullTitle: `Fork: ${step.title}`
        })
        let rowBottom = childY + 30
        if (children.length === 0) {
          // Empty group: just the fork and join bars.
          rowBottom = childY
        }
        children.forEach((child, i) => {
          const cxChild = centers[i] as number
          const node = stepNode(child, cxChild, childY, FLOW.branchW, disabled || child.disabled, step.id, i)
          nodes.push(node)
          addBadge(child, cxChild, childY - 16, 18)
          edge([{ x: cxChild, y: forkY + FLOW.bar }, { x: cxChild, y: childY }], 'fork')
          rowBottom = Math.max(rowBottom, childY + node.h)
        })
        const joinY = rowBottom + 40
        nodes.push({
          id: `join:${step.id}`,
          kind: 'join',
          title: '',
          x: barLeft,
          y: joinY,
          w: barRight - barLeft,
          h: FLOW.bar,
          disabled,
          selectable: false,
          fullTitle: `Join: ${step.title}`
        })
        children.forEach((_, i) => {
          const cxChild = centers[i] as number
          edge([{ x: cxChild, y: childY + FLOW.nodeH }, { x: cxChild, y: joinY }], 'join')
        })
        const boxBottom = joinY + FLOW.bar + 10
        boxes.push({
          id: `box:${step.id}`,
          stepId: step.id,
          kind: 'parallel',
          title: step.title,
          subtitle: `${children.length} in parallel`,
          x: cx - width / 2,
          y,
          w: width,
          h: boxBottom - y,
          disabled,
          parentId: null,
          index: topIndex
        })
        return { entry: { x: cx, y: forkY }, exit: { x: cx, y: joinY + FLOW.bar }, bottom: boxBottom }
      }
    }
  }

  const blocks = steps.map((step, i) => (step.kind === 'loop' || step.kind === 'for-each' ? loopBlock(step, i) : step.kind === 'parallel' ? parallelBlock(step, i) : leafBlock(step, i)))
  // Loops reach further right than left (back-edge margin), so the shared centre line sits at the widest left extent.
  const cx = FLOW.pad + Math.max(FLOW.nodeW / 2, ...blocks.map((b) => b.left))

  const start: FlowNode = {
    id: 'start',
    kind: 'start',
    title: 'Start',
    x: cx - FLOW.terminal.w / 2,
    y: FLOW.pad,
    w: FLOW.terminal.w,
    h: FLOW.terminal.h,
    disabled: false,
    selectable: false,
    fullTitle: 'Start'
  }
  nodes.push(start)
  let previousExit: Pt = { x: cx, y: start.y + start.h }
  let y = start.y + start.h + FLOW.gapY
  for (const block of blocks) {
    const placed = block.place(cx, y)
    edge([previousExit, placed.entry], 'flow')
    previousExit = placed.exit
    y = placed.bottom + FLOW.gapY
  }
  let addSlot: FlowRect | undefined
  if (options.addSlot) {
    addSlot = { x: cx - FLOW.nodeW / 2, y, w: FLOW.nodeW, h: FLOW.addH }
    edge([previousExit, { x: cx, y }], 'flow')
    previousExit = { x: cx, y: y + FLOW.addH }
    y += FLOW.addH + FLOW.gapY
  }
  const end: FlowNode = {
    id: 'end',
    kind: 'end',
    title: 'End',
    x: cx - FLOW.terminal.w / 2,
    y,
    w: FLOW.terminal.w,
    h: FLOW.terminal.h,
    disabled: false,
    selectable: false,
    fullTitle: 'End'
  }
  nodes.push(end)
  edge([previousExit, { x: cx, y: end.y }], 'flow')

  const right = Math.max(
    cx + FLOW.terminal.w / 2,
    ...nodes.map((n) => n.x + n.w),
    ...boxes.map((b) => b.x + b.w),
    ...badges.map((b) => b.x + 16 + b.label.length * 6.2)
  )
  const width = right + FLOW.pad
  return { width, height: end.y + end.h + FLOW.pad, nodes, edges, boxes, badges, addSlot }
}

/** The second line of a "Run the app" node: the platforms it runs, or the one device it uses. */
function runAppSubtitle(step: Step): string {
  const app = appRunOf(step)
  const platforms = appPlatformsOf(app)
  const only = platforms[0]
  if (!only) return 'Run the app · none chosen'
  if (platforms.length > 1) return `Run the app · ${platforms.map((p) => (p === 'ios' ? 'iOS' : p === 'web' ? 'Web' : 'Android')).join(' + ')}`
  if (only === 'web') return 'Run the app · Web'
  const target = app?.[only]?.target
  return `Device · ${target ? truncateText(describeTarget(target), 24) : 'none chosen'}`
}
