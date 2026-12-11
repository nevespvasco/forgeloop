import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { CountBadge } from './CountBadge'
import { Icon, type IconName } from './Icon'

export interface TabItem<Id extends string> {
  id: Id
  label: string
  icon?: IconName
  badge?: number
  /** A quiet mark of progress next to the label. Never blocks anything. */
  done?: boolean
}

interface TabsProps<Id extends string> {
  label: string
  tabs: readonly TabItem<Id>[]
  value: Id
  onChange(id: Id): void
  /** Prefix used for tab/panel ids; panels use `${idPrefix}-panel-${id}`. */
  idPrefix: string
}

export function tabPanelProps(idPrefix: string, id: string): { id: string; role: 'tabpanel'; 'aria-labelledby': string; tabIndex: 0 } {
  return { id: `${idPrefix}-panel-${id}`, role: 'tabpanel', 'aria-labelledby': `${idPrefix}-tab-${id}`, tabIndex: 0 }
}

export function Tabs<Id extends string>({ label, tabs, value, onChange, idPrefix }: TabsProps<Id>) {
  const listRef = useRef<HTMLDivElement>(null)
  // One underline that slides to the selected tab. Until it has been measured the tab draws its own, so nothing flashes.
  const [ink, setInk] = useState<{ left: number; width: number } | null>(null)
  useLayoutEffect(() => {
    const list = listRef.current
    const el = list?.querySelector<HTMLElement>(`[data-tab="${value}"]`)
    if (!list || !el) return
    const measure = (): void => setInk({ left: el.offsetLeft, width: el.offsetWidth })
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [value, tabs])

  const onKeyDown = (event: KeyboardEvent): void => {
    const index = tabs.findIndex((t) => t.id === value)
    const move = (to: number): void => {
      const next = tabs[(to + tabs.length) % tabs.length]
      if (!next) return
      onChange(next.id)
      listRef.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus()
    }
    if (event.key === 'ArrowRight') move(index + 1)
    else if (event.key === 'ArrowLeft') move(index - 1)
    else if (event.key === 'Home') move(0)
    else if (event.key === 'End') move(tabs.length - 1)
    else return
    event.preventDefault()
  }

  return (
    <div ref={listRef} className="tabs" data-ink={ink ? 'on' : undefined} role="tablist" tabIndex={-1} aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          data-tab={tab.id}
          id={`${idPrefix}-tab-${tab.id}`}
          aria-selected={tab.id === value}
          aria-controls={`${idPrefix}-panel-${tab.id}`}
          aria-description={tab.done ? 'Done' : undefined}
          tabIndex={tab.id === value ? 0 : -1}
          className="tabs__tab"
          onClick={() => onChange(tab.id)}
        >
          {tab.icon ? <Icon name={tab.icon} /> : null}
          {tab.label}
          {tab.badge ? <CountBadge count={tab.badge} /> : null}
          {tab.done ? <span className="tabs__done" title="Done" aria-hidden="true"><Icon name="check" size={12} /></span> : null}
        </button>
      ))}
      {ink ? <span className="tabs__ink" aria-hidden="true" style={{ transform: `translateX(${ink.left}px)`, width: ink.width }} /> : null}
    </div>
  )
}
