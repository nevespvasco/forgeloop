import type { ReactNode } from 'react'

interface SectionProps {
  title: string
  /** One short sentence, only when the title does not say it all. */
  description?: ReactNode
  /** A button or a badge on the right of the title. */
  action?: ReactNode
  /** Lets a link scroll to this section. */
  id?: string
  className?: string
  children: ReactNode
}

/**
 * A named group of settings: its name on the left, its fields on the right, a line between groups (ADR-0177). Every settings screen of
 * the app, of a factory and of a project is a stack of these.
 */
export function SettingsBlock({ title, description, action, id, className, children }: SectionProps) {
  return (
    <section className={`settings-block${className ? ` ${className}` : ''}`} aria-label={title} id={id}>
      <header>
        <h2 className="settings-block__title">{title}</h2>
        {description ? <p className="settings-block__description">{description}</p> : null}
        {action ? <div className="settings-block__action">{action}</div> : null}
      </header>
      <div className="settings-block__body">{children}</div>
    </section>
  )
}
