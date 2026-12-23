import type { ReactNode } from 'react'
import { Callout } from '@/components/Callout'
import { Icon, type IconName } from '@/components/Icon'
import './runs.css'

interface Props {
  /** What the section is called for a screen reader. */
  label: string
  icon: IconName
  title: string
  /** What each answer does. It always wraps: this is the text that protects the person. */
  note: string
  busy: boolean
  error?: string
  /** Ctrl/Cmd+Enter while the focus is inside this panel. Leave it out where only a click may answer: whatever runs or writes. */
  onModEnter?(): void
  children?: ReactNode
  actions: ReactNode
}

/** The one shape of every waiting step: what it asks, the exact thing it is about, then the answers. */
export function Gate({ label, icon, title, note, busy, error, onModEnter, children, actions }: Props) {
  return (
    <section
      className="approval"
      data-approval-panel
      aria-label={label}
      aria-busy={busy || undefined}
      onKeyDown={(e) => {
        if (!onModEnter || busy || e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return
        // A dialog opened from here is a child in React's tree but not on the page: its keys are not an answer.
        if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return
        e.preventDefault()
        onModEnter()
      }}
    >
      <div className="approval__head">
        <Icon name={icon} size={18} />
        <div className="approval__head-text">
          <h3 className="approval__title">{title}</h3>
          <p className="approval__note">{note}</p>
        </div>
      </div>
      {children}
      {error ? (
        <Callout tone="danger" role="alert" icon={<Icon name="errorCircle" size={16} />} title="Your answer was not sent">
          {error}
        </Callout>
      ) : null}
      <div className="approval__actions">{actions}</div>
    </section>
  )
}
