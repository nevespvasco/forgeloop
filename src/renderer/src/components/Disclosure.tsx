import { useId, useState, type ReactNode } from 'react'
import { Collapse } from './Collapse'
import { Icon } from './Icon'

interface Props {
  /** What the toggle says. Keep it the same open and closed ("Details"), the chevron shows the state. */
  label: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  /** Controlled mode. */
  open?: boolean
  onToggle?(open: boolean): void
  /** `link` is an inline text toggle; `row` is a full-width bar with the chevron on the left. */
  variant?: 'link' | 'row'
  /** Something at the end of a `row` toggle: a count, a badge. */
  aside?: ReactNode
  className?: string
}

/** A toggle and the region it shows, animated: replaces `<details>` and the hand-made "Show / Hide" buttons. */
export function Disclosure({ label, children, defaultOpen = false, open: controlled, onToggle, variant = 'link', aside, className }: Props) {
  const id = useId()
  const [inner, setInner] = useState(defaultOpen)
  const open = controlled ?? inner
  const toggle = (): void => {
    if (controlled === undefined) setInner(!open)
    onToggle?.(!open)
  }
  return (
    <div className={`disclosure disclosure--${variant}${className ? ` ${className}` : ''}`}>
      <button type="button" className="disclosure__toggle" aria-expanded={open} aria-controls={id} onClick={toggle}>
        <Icon name="chevronRight" size={14} className="disclosure__chevron" />
        <span className="disclosure__label">{label}</span>
        {aside ? <span className="disclosure__aside">{aside}</span> : null}
      </button>
      <Collapse open={open} id={id}>{children}</Collapse>
    </div>
  )
}
