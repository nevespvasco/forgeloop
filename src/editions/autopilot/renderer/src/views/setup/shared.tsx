import type { ReactNode } from 'react'
import type { EditionProjectConfig } from '@autopilot/shared/types'

/** What every tab of a project's setup is given: the config being edited, and a way to change part of it. */
export interface TabProps {
  config: EditionProjectConfig
  patch(next: Partial<EditionProjectConfig>): void
}

/** A tab's heading and the one sentence that says, in plain words, what it is for. */
export function TabHead({ title, children }: { title: string; children: ReactNode }) {
  return (
    <header className="ap-tab__head">
      <h3>{title}</h3>
      <p className="ap-muted">{children}</p>
    </header>
  )
}

/** A titled group of fields inside a tab, with the fields side by side when there is room. */
export function Group({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="ap-group" aria-label={title}>
      <h4>{title}</h4>
      {hint ? <p className="ap-faint">{hint}</p> : null}
      <div className="ap-grid">{children}</div>
    </section>
  )
}
