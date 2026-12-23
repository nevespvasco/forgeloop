import type { ReactNode } from 'react'
import { routeHref, type Route } from '@/lib/router'

interface RowProps {
  title: ReactNode
  /** Quiet text after the title; it is cut before the title is. */
  sub?: ReactNode
  icon?: ReactNode
  /** Status, dates and numbers at the right edge. Never a control: the whole row is one. */
  end?: ReactNode
  /** Controls beside the row (a menu, a switch), always visible. */
  actions?: ReactNode
  /** Before the row: a checkbox while selecting. */
  before?: ReactNode
  selected?: boolean
  /** A row is a link when it opens an address, a button otherwise. */
  to?: Route
  onSelect?: () => void
  label?: string
}

/** A flat, full-width list (ADR-0177): no box around it, one line per thing. */
export function Rows({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return <ul className={`rows${className ? ` ${className}` : ''}`} aria-label={label}>{children}</ul>
}

export function Row({ title, sub, icon, end, actions, before, selected, to, onSelect, label }: RowProps) {
  const inside = (
    <>
      {icon ? <span className="row__icon">{icon}</span> : null}
      <span className="row__text">
        <span className="row__title">{title}</span>
        {sub ? <span className="row__sub">{sub}</span> : null}
      </span>
      {end ? <span className="row__end">{end}</span> : null}
    </>
  )
  return (
    <li className={`row${selected ? ' is-selected' : ''}`}>
      {before}
      {to ? (
        <a className="row__main" href={routeHref(to)} data-nav-item aria-current={selected ? 'true' : undefined} aria-label={label} onClick={onSelect ? (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); onSelect() } : undefined}>{inside}</a>
      ) : (
        <button type="button" className="row__main" data-nav-item aria-current={selected ? 'true' : undefined} aria-label={label} onClick={onSelect}>{inside}</button>
      )}
      {actions ? <span className="row__actions">{actions}</span> : null}
    </li>
  )
}

/** A quiet heading between groups of rows. */
export function RowsHeading({ children, count, id, end }: { children: ReactNode; count?: number; id?: string; end?: ReactNode }) {
  return (
    <div className="rows__heading">
      <h2 id={id}>{children}</h2>
      {count === undefined ? null : <span className="page-header__count">{count.toLocaleString()}</span>}
      {end ? <span className="rows__heading-end">{end}</span> : null}
    </div>
  )
}
