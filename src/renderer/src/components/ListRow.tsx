import type { ReactNode } from 'react'
import { Icon, type IconName } from './Icon'

interface Props {
  as?: 'li' | 'div'
  /** An icon name, or any node (a status icon, a glyph). */
  leading?: IconName | ReactNode
  title: ReactNode
  /** A `MetaRow`, or any short line under the title. */
  meta?: ReactNode
  /** Buttons, a badge, a time. Kept outside the clickable area so they never nest interactive elements. */
  trailing?: ReactNode
  selected?: boolean
  /** Makes the main area a button. */
  onSelect?(): void
  /** Makes the main area a link. */
  href?: string
  'aria-label'?: string
  className?: string
}

const isIconName = (v: unknown): v is IconName => typeof v === 'string'

/** One row of a list: leading mark, title and meta, trailing actions, and a selected state. */
export function ListRow({ as: Tag = 'li', leading, title, meta, trailing, selected, onSelect, href, className, ...rest }: Props) {
  const body = (
    <>
      {leading ? <span className="list-row__leading">{isIconName(leading) ? <Icon name={leading} size={16} /> : leading}</span> : null}
      <span className="list-row__text">
        <span className="list-row__title">{title}</span>
        {meta ? <span className="list-row__meta">{meta}</span> : null}
      </span>
    </>
  )
  return (
    <Tag className={`list-row${className ? ` ${className}` : ''}`} data-selected={selected || undefined}>
      {onSelect ? (
        <button type="button" className="list-row__main" aria-current={selected || undefined} aria-label={rest['aria-label']} onClick={onSelect}>{body}</button>
      ) : href ? (
        <a className="list-row__main" href={href} aria-current={selected || undefined} aria-label={rest['aria-label']}>{body}</a>
      ) : (
        <div className="list-row__main">{body}</div>
      )}
      {trailing ? <div className="list-row__trailing">{trailing}</div> : null}
    </Tag>
  )
}
