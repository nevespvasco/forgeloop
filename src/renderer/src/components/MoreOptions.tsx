import { useEffect, useId, useState, type ReactNode } from 'react'
import { Collapse } from 'aifactory-ui'
import { Icon } from './Icon'

interface Props {
  /** What the options are about, as a name a person would look for: "Advanced", "More options for this step". */
  label?: string
  /** What differs from the default, in plain words. Shown while closed, so a changed setting is never hidden. */
  changed?: readonly (string | false | undefined)[]
  /** Something inside needs fixing: opens by itself and says so. */
  issue?: string | undefined
  children: ReactNode
}

/**
 * The one place for settings most people never change (ADR-0177): a named line that is always there, says what was changed inside, and
 * opens on a press.
 */
export function MoreOptions({ label = 'More options', changed = [], issue, children }: Props) {
  const id = useId()
  const [open, setOpen] = useState(issue !== undefined)
  useEffect(() => {
    if (issue !== undefined) setOpen(true)
  }, [issue])
  const differences = changed.filter((text): text is string => !!text)
  return (
    <section className={`more-options${open ? ' more-options--open' : ''}`}>
      <button type="button" className="more-options__head" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Icon name="chevronRight" size={14} className="more-options__chevron" />
        <span className="more-options__label">{label}</span>
        {issue ? <span className="more-options__note more-options__note--issue">{issue}</span> : !open && differences.length > 0 ? <span className="more-options__note truncate">{differences.join(' · ')}</span> : null}
      </button>
      <Collapse open={open} id={id}>
        <div className="more-options__body stack">{children}</div>
      </Collapse>
    </section>
  )
}
