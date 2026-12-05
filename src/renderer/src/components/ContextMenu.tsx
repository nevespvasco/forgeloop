import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'
import { Kbd } from './Kbd'
import type { MenuItem } from './Menu'

interface Props {
  items: readonly MenuItem[]
  label: string
  /** Where the pointer was; null keeps the menu closed. */
  point: { x: number; y: number } | null
  onClose(): void
}

/** The same menu as the three-dots one, opened where the user right-clicked. */
export function ContextMenu({ items, label, point, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState({ top: 0, left: 0 })

  // Keep it on screen: flip up or left when it would overflow.
  useLayoutEffect(() => {
    if (!point) return
    const box = ref.current?.getBoundingClientRect()
    const width = box?.width ?? 0
    const height = box?.height ?? 0
    setAt({
      left: Math.max(8, Math.min(point.x, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(point.y, window.innerHeight - height - 8))
    })
  }, [point])

  useEffect(() => {
    if (!point) return
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus()
    const onPointer = (event: MouseEvent): void => {
      if (!ref.current?.contains(event.target as Node)) onClose()
    }
    window.addEventListener('mousedown', onPointer)
    window.addEventListener('resize', onClose)
    window.addEventListener('blur', onClose)
    window.addEventListener('scroll', onClose, true)
    return () => {
      window.removeEventListener('mousedown', onPointer)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('scroll', onClose, true)
    }
  }, [point, onClose])

  if (!point) return null

  const onKeyDown = (event: React.KeyboardEvent): void => {
    const nodes = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])]
    const index = nodes.indexOf(document.activeElement as HTMLElement)
    const focusAt = (i: number): void => nodes[(i + nodes.length) % nodes.length]?.focus()
    if (event.key === 'ArrowDown') (event.preventDefault(), focusAt(index + 1))
    else if (event.key === 'ArrowUp') (event.preventDefault(), focusAt(index - 1))
    else if (event.key === 'Home') (event.preventDefault(), focusAt(0))
    else if (event.key === 'End') (event.preventDefault(), focusAt(nodes.length - 1))
    else if (event.key === 'Escape') (event.preventDefault(), event.stopPropagation(), onClose())
    else if (event.key === 'Tab') onClose()
  }

  return createPortal(
    <div ref={ref} role="menu" tabIndex={-1} aria-label={label} className="menu" style={{ top: at.top, left: at.left }} onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}>
      {items.map((item) => (
        <div key={item.id} role="none">
          {item.separated ? <div className="menu__separator" role="separator" /> : null}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={item.disabled}
            className={`menu__item${item.danger ? ' menu__item--danger' : ''}`}
            onClick={() => {
              onClose()
              item.onSelect()
            }}
          >
            {item.icon ? <Icon name={item.icon} /> : <span className="menu__icon-gap" />}
            <span className="menu__label">{item.label}</span>
            {item.shortcut ? <Kbd shortcut={item.shortcut} /> : null}
          </button>
        </div>
      ))}
    </div>,
    document.body
  )
}
