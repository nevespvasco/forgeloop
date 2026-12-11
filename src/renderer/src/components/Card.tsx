import type { HTMLAttributes, ReactNode } from 'react'
import { SectionHeading } from './SectionHeading'

type Tone = 'default' | 'accent' | 'sunken'

interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: 'section' | 'div' | 'article' | 'li'
  /** `accent` is for what waits on the user (an approval, a question); `sunken` for a quiet inset area. */
  tone?: Tone
  /** Gets a hover and focus treatment: use it when the whole card is a button or a link. */
  interactive?: boolean
  /** Remove the inner padding (a table or a list that runs to the edge). */
  flush?: boolean
}

/** The surface everything sits on: one padding, one radius, three tones. */
export function Card({ as: Tag = 'section', tone = 'default', interactive, flush, className, children, ...rest }: CardProps) {
  return (
    <Tag className={`card card--${tone}${interactive ? ' card--interactive' : ''}${flush ? ' card--flush' : ''}${className ? ` ${className}` : ''}`} {...rest}>
      {children}
    </Tag>
  )
}

interface HeaderProps {
  title: ReactNode
  /** Heading element; the page decides the level. */
  as?: 'h2' | 'h3'
  id?: string
  /** A number or a short text shown as a badge next to the title. */
  count?: number | string
  /** Help text shown in a tooltip beside the title. */
  tip?: string
  /** Names the tooltip; defaults to the title when it is plain text. */
  topic?: string
  /** What sits on the right: a button, a menu, a link. */
  actions?: ReactNode
}

/** The title row of a card: title, optional count and tip, and the actions on the right. */
export function CardHeader({ title, as = 'h2', id, count, tip, topic, actions }: HeaderProps) {
  return (
    <div className="card__head">
      <SectionHeading as={as} id={id} size="section" count={count} tip={tip} topic={topic ?? (typeof title === 'string' ? title : 'this section')}>
        {title}
      </SectionHeading>
      {actions ? <div className="card__actions">{actions}</div> : null}
    </div>
  )
}
