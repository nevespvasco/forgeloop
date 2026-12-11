import type { ReactNode } from 'react'
import { CountBadge } from './CountBadge'
import { InfoTip } from './InfoTip'

interface Props {
  as?: 'h2' | 'h3' | 'h4'
  id?: string
  className?: string
  /** `section` is a card or page section title; `sub` a title inside one; `overline` small caps for a group label. */
  size?: 'section' | 'sub' | 'overline'
  /** The explanation that used to sit in a paragraph under the title. Shown in a tooltip beside it. */
  tip?: string
  /** Names the tooltip ("More about <topic>"). Needed with `tip`. */
  topic?: string
  /** A number shown as a pill after the title. */
  count?: number | string
  children: ReactNode
  /** Extra content on the right of the title row (a badge, a button). */
  aside?: ReactNode
}

/** A title with its helper text one hover away, instead of a paragraph underneath. */
export function SectionHeading({ as: Tag = 'h3', id, className, size = 'section', tip, topic, count, children, aside }: Props) {
  return (
    <div className={`section-heading section-heading--${size}`}>
      <Tag id={id} className={className}>{children}</Tag>
      {count !== undefined ? (typeof count === 'number' ? <CountBadge count={count} tone="neutral" showZero /> : <span className="faint">{count}</span>) : null}
      {tip ? <InfoTip text={tip} topic={topic ?? 'this section'} /> : null}
      {aside ? <span className="section-heading__aside">{aside}</span> : null}
    </div>
  )
}
