import { useState, type ReactNode } from 'react'
import './models.css'

interface Props {
  /** What the section holds, after "Advanced: ". */
  title: string
  /** A short status shown next to the title, e.g. "2 kinds mapped". */
  status?: string
  /** Open on first render (a mapping someone already set stays in view). The user toggles it afterwards. */
  initiallyOpen: boolean
  children: ReactNode
}

/** A settings group most people never need, closed by default (ADR-0037: tiers cover the usual case). */
export function AdvancedSection({ title, status, initiallyOpen, children }: Props) {
  // Read once: re-rendering with a new value must not snap the section open or shut under the user.
  const [open] = useState(initiallyOpen)
  return (
    <details className="model-advanced" open={open}>
      <summary className="model-advanced__summary">
        <span>Advanced: {title}</span>
        {status ? <span className="faint">{status}</span> : null}
      </summary>
      <div className="model-advanced__body">{children}</div>
    </details>
  )
}
