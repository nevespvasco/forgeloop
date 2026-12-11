import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { dropIndex, dropMarker, flowSiblings, type FlowLayout, type FlowRect } from '@/lib/flowLayout'
import type { Step } from '@shared/domain'

/** What the drag handlers need to know about the item they are attached to. */
export interface FlowItem {
  stepId: string
  parentId: string | null
  index: number
  title: string
  rect: FlowRect
}

export interface Drag {
  item: FlowItem
  startX: number
  startY: number
  dx: number
  dy: number
  /** False until the pointer has moved a few pixels, so a plain click still opens the step. */
  active: boolean
  target: number
}

export interface FlowItemHandlers {
  onPointerDown(e: PointerEvent<HTMLElement>): void
  onPointerMove(e: PointerEvent<HTMLElement>): void
  onPointerUp(e: PointerEvent<HTMLElement>): void
  onPointerCancel(): void
  onClick(): void
  onKeyDown(e: KeyboardEvent<HTMLElement>): void
}

const DRAG_THRESHOLD = 4

interface Options {
  layout: FlowLayout
  steps: readonly Step[]
  /** The element the layout's coordinates are measured from. */
  stage: RefObject<HTMLElement | null>
  onSelect(stepId: string): void
  /** Reorder inside one list: the top level when `parentId` is null, else the body / children of that step. */
  onMove(parentId: string | null, from: number, to: number): void
}

/**
 * Moving a step in the flow: pointer drag (the row it would land on shows a line, letting go moves it) and Alt with an arrow
 * key. Siblings run down a list and across a parallel group, so the arrows follow the axis of the list the step is in.
 */
export function useFlowDrag({ layout, steps, stage, onSelect, onMove }: Options) {
  const [drag, setDrag] = useState<Drag | null>(null)
  const justDragged = useRef(false)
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

  const move = (parentId: string | null, from: number, to: number, focused: HTMLElement | null): void => {
    onMove(parentId, from, to)
    // Reordering moves DOM nodes, which drops focus; put it back.
    requestAnimationFrame(() => {
      if (focused?.isConnected && document.activeElement !== focused) focused.focus()
    })
  }

  const handlers = (item: FlowItem): FlowItemHandlers => ({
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
      const box = stage.current?.getBoundingClientRect()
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

  const marker =
    drag?.active && drag.target !== drag.item.index
      ? dropMarker(flowSiblings(layout, drag.item.parentId), drag.item.index, drag.target, kindOf(drag.item.parentId) === 'parallel' ? 'x' : 'y')
      : null

  return { drag, handlers, marker }
}
