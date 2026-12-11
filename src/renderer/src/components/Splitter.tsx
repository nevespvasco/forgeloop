import { useCallback, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { clampWidth, parseWidth, widthAfterKey } from '@/lib/splitter'
import { prefKey } from '@/lib/storageKeys'

/**
 * A draggable width for the first pane of a two-pane layout, remembered on this machine. Returns the style to put on
 * the layout (it sets `--split`) and the handle to render between the panes. The handle is a keyboard-operable
 * separator: arrows nudge it, Home and End go to the limits, double click resets it.
 */
export function useSplitter(name: string, { initial, min, max }: { initial: number; min: number; max: number }): { style: CSSProperties; handle: React.ReactElement } {
  const key = prefKey(`split.${name}`)
  const [width, setWidth] = useState(() => {
    try {
      return parseWidth(window.localStorage.getItem(key), min, max, initial)
    } catch {
      return initial
    }
  })
  const drag = useRef<{ startX: number; startWidth: number } | undefined>(undefined)

  const commit = useCallback(
    (next: number): void => {
      setWidth(next)
      try {
        window.localStorage.setItem(key, String(next))
      } catch {
        // Storage can be unavailable; the width then lasts until the view closes.
      }
    },
    [key]
  )

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    drag.current = { startX: e.clientX, startWidth: width }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    if (!drag.current) return
    setWidth(clampWidth(drag.current.startWidth + e.clientX - drag.current.startX, min, max, width))
  }
  const onPointerUp = (e: PointerEvent<HTMLDivElement>): void => {
    if (!drag.current) return
    const next = clampWidth(drag.current.startWidth + e.clientX - drag.current.startX, min, max, width)
    drag.current = undefined
    commit(next)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const next = widthAfterKey(width, e.key, min, max)
    if (next === undefined) return
    e.preventDefault()
    commit(next)
  }

  const handle = (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the list"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onKeyDown={onKeyDown}
      onDoubleClick={() => commit(initial)}
    />
  )
  return { style: { ['--split' as string]: `${width}px` }, handle }
}

/** The list pane's starting width: a third of a wide window instead of a narrow column, never below `floor` and never above 900px. */
export function listWidth(floor: number): number {
  const wide = typeof window === 'undefined' ? 0 : Math.round(window.innerWidth * 0.3)
  return Math.min(900, Math.max(floor, wide))
}
