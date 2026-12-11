import type { ReactNode } from 'react'
import { InfoTip } from '@nevespvasco/dark-ui-kit'

interface Props {
  as?: 'h2' | 'h3'
  id?: string
  className?: string
  /** The explanation that used to sit in a paragraph under the title. Shown in a tooltip beside it. */
  tip?: string
  /** Names the tooltip button ("More about <topic>"). */
  topic: string
  children: ReactNode
  /** Extra content on the right of the title row (a badge, a button). */
  aside?: ReactNode
}

/** A title with its helper text one hover away, instead of a paragraph underneath. */
export function SectionHeading({ as: Tag = 'h3', id, className, tip, topic, children, aside }: Props) {
  return (
    <div className="section-heading">
      <Tag id={id} className={className}>{children}</Tag>
      {tip ? <InfoTip text={tip} topic={topic} /> : null}
      {aside ? <span className="section-heading__aside">{aside}</span> : null}
    </div>
  )
}
