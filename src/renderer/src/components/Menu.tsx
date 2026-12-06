import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button, IconButton } from './Button'
import { Icon, type IconName } from './Icon'
import { Kbd } from './Kbd'

export interface MenuItem {
  id: string
  label: string
  /** One short line under the label, for choices that are not self-explanatory. */
  description?: string
  icon?: IconName
  /** Colour family of the icon (a step kind's tone, ADR-0050). */
  tone?: string
  shortcut?: string
  danger?: boolean
  disabled?: boolean
  /** Draws a divider above this item. */
  separated?: boolean
  onSelect(): void
}

interface MenuProps {
  items: readonly MenuItem[]
  /** Visible label; omit for an icon-only trigger (then `label` becomes the accessible name). */
  label: string
  icon?: IconName
  iconOnly?: boolean
  variant?: 'primary' | 'secondary' | 'ghost'
  align?: 'start' | 'end'
  size?: 'sm' | 'md'
  header?: ReactNode
}

interface Position {
  top: number
  left?: number
  right?: number
}

export function Menu({ items, label, icon, iconOnly, variant = iconOnly ? 'ghost' : 'secondary', align = 'start', size = 'md', header }: MenuProps) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<Position>({ top: 0 })
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuId = useId()

  const close = (restoreFocus: boolean): void => {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }

  const toggle = (): void => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    setPosition(
      align === 'end'
        ? { top: rect.bottom + 4, right: window.innerWidth - rect.right }
        : { top: rect.bottom + 4, left: rect.left }
    )
    setOpen((o) => !o)
  }

  // Flip above the trigger when there is not enough room below.
  useLayoutEffect(() => {
    if (!open) return
    const menu = menuRef.current?.getBoundingClientRect()
    const trigger = triggerRef.current?.getBoundingClientRect()
    if (menu && trigger && menu.bottom > window.innerHeight - 8) {
      setPosition((p) => ({ ...p, top: Math.max(8, trigger.top - menu.height - 4) }))
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus()
    const onPointer = (event: MouseEvent): void => {
      const target = event.target as Node
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) setOpen(false)
    }
    const dismiss = (): void => setOpen(false)
    document.addEventListener('mousedown', onPointer)
    window.addEventListener('resize', dismiss)
    window.addEventListener('blur', dismiss)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('blur', dismiss)
    }
  }, [open])

  const onMenuKeyDown = (event: React.KeyboardEvent): void => {
    const nodes = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])]
    const index = nodes.indexOf(document.activeElement as HTMLElement)
    const focusAt = (i: number): void => nodes[(i + nodes.length) % nodes.length]?.focus()
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        focusAt(index + 1)
        break
      case 'ArrowUp':
        event.preventDefault()
        focusAt(index - 1)
        break
      case 'Home':
        event.preventDefault()
        focusAt(0)
        break
      case 'End':
        event.preventDefault()
        focusAt(nodes.length - 1)
        break
      case 'Escape':
        event.preventDefault()
        event.stopPropagation()
        close(true)
        break
      case 'Tab':
        close(false)
        break
    }
  }

  const triggerProps = {
    ref: triggerRef,
    'aria-haspopup': 'menu' as const,
    'aria-expanded': open,
    'aria-controls': open ? menuId : undefined,
    onClick: toggle
  }

  return (
    <>
      {iconOnly ? (
        <IconButton icon={icon ?? 'more'} label={label} size={size} {...triggerProps} variant={variant === 'primary' ? 'secondary' : variant} />
      ) : (
        <Button variant={variant} size={size} icon={icon} {...triggerProps}>
          {label}
          <Icon name="chevronDown" size={14} />
        </Button>
      )}
      {open
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              role="menu"
              aria-label={label}
              className="menu"
              style={{ top: position.top, left: position.left, right: position.right }}
              onKeyDown={onMenuKeyDown}
            >
              {header}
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
                      close(true)
                      item.onSelect()
                    }}
                  >
                    {item.icon ? item.tone ? <span className="menu__tone" data-tone={item.tone}><Icon name={item.icon} /></span> : <Icon name={item.icon} /> : <span className="menu__icon-gap" />}
                    {item.description ? (
                      <span className="menu__text">
                        <span className="menu__label">{item.label}</span>
                        <span className="menu__desc">{item.description}</span>
                      </span>
                    ) : (
                      <span className="menu__label">{item.label}</span>
                    )}
                    {item.shortcut ? <Kbd shortcut={item.shortcut} /> : null}
                  </button>
                </div>
              ))}
            </div>,
            document.body
          )
        : null}
    </>
  )
}
