import { useId, useState, type ReactNode } from 'react'
import { Collapse } from 'aifactory-ui'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { ToggleSwitch } from '@/components/Fields'
import { Icon, type IconName } from '@/components/Icon'

interface Props {
  icon: IconName
  name: string
  description: string
  badge?: { tone: 'success' | 'warning' | 'neutral'; label: string }
  /** Its one switch. Leave it out for something that is set up with a button. */
  toggle?: { on: boolean; set(on: boolean): void }
  /** A button instead of the switch. */
  action?: ReactNode
  /** A line about its state, always visible. */
  note?: ReactNode
  /** The settings, shown under the row once it is on. */
  children?: ReactNode
}

/** One integration in the list: what it is, its state, its switch, and its settings opening in place. */
export function IntegrationRow({ icon, name, description, badge, toggle, action, note, children }: Props) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const hasSettings = !!children && toggle?.on !== false
  return (
    <li className="integration-row">
      <div className="integration-row__head">
        <Icon name={icon} size={18} className="integration-row__icon" />
        <div className="integration-row__text">
          <span className="integration-row__name">
            {name}
            {badge ? <Badge tone={badge.tone}>{badge.label}</Badge> : null}
          </span>
          <span className="integration-row__description">{description}</span>
        </div>
        <div className="integration-row__controls">
          {hasSettings ? (
            <Button size="sm" icon={open ? 'chevronUp' : 'chevronDown'} aria-expanded={open} aria-controls={id} aria-label={`${name} settings`} onClick={() => setOpen(!open)}>Settings</Button>
          ) : null}
          {action}
          {toggle ? (
            <ToggleSwitch
              checked={toggle.on}
              aria-label={`Use ${name}`}
              onChange={(on) => {
                toggle.set(on)
                // Something just switched on almost always needs a key next.
                setOpen(on)
              }}
            />
          ) : null}
        </div>
      </div>
      {note}
      {hasSettings ? (
        <Collapse open={open} id={id}>
          <div className="integration-row__body">{children}</div>
        </Collapse>
      ) : null}
    </li>
  )
}
