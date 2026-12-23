import type { ReactNode } from 'react'
import { routeHref, type Route } from '@/lib/router'
import { Icon } from './Icon'

interface PageHeaderProps {
  title: string
  /** A quiet number after the title. */
  count?: number
  /** Where this page hangs: shown before the title as a link. */
  parent?: { label: string; to: Route }
  /** Right after the title: a rename button, a state. */
  beside?: ReactNode
  /** Tabs or filters, between the title and the right edge. */
  children?: ReactNode
  /** Search first, the primary action last (ADR-0079). */
  actions?: ReactNode
}

/** The one row at the top of every page (ADR-0177): what it is, what can be switched, what can be done. Explanations live in the page. */
export function PageHeader({ title, count, parent, beside, children, actions }: PageHeaderProps) {
  return (
    <header className="page-header">
      <div className="page-header__lead">
        {parent ? (
          <>
            <a className="page-header__parent" href={routeHref(parent.to)}>{parent.label}</a>
            <Icon name="chevronRight" size={12} className="page-header__sep" />
          </>
        ) : null}
        <h1 className="page-header__title truncate">{title}</h1>
        {count === undefined ? null : <span className="page-header__count">{count.toLocaleString()}</span>}
        {beside}
      </div>
      {children ? <div className="page-header__middle">{children}</div> : null}
      {actions ? <div className="page-header__actions">{actions}</div> : null}
    </header>
  )
}
