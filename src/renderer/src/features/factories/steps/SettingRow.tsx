import { createContext, useContext, useId, useState, type ReactNode } from 'react'
import { Collapse } from '@/components/Collapse'
import { SwitchControl } from '@/components/Fields'
import { Overline } from '@/components/Bits'
import { Icon, type IconName } from '@/components/Icon'

/*
 * The one pattern for every optional setting of a step: a line that names the setting and says its current value in plain
 * words. Open it to change it (one row open at a time), or, for a plain on/off, flip the switch on the line itself.
 */

interface GroupState {
  open: string | null
  setOpen(id: string | null): void
}
const GroupContext = createContext<GroupState | null>(null)

export function SettingsGroup({ label = 'Settings', children }: { label?: string; children: ReactNode }) {
  const [open, setOpen] = useState<string | null>(null)
  const headingId = useId()
  return (
    <GroupContext.Provider value={{ open, setOpen }}>
      <section className="step-settings" aria-labelledby={headingId}>
        <Overline as="h4" className="step-settings__title"><span id={headingId}>{label}</span></Overline>
        <ul className="step-settings__list">{children}</ul>
      </section>
    </GroupContext.Provider>
  )
}

interface RowProps {
  icon: IconName
  label: string
  /** The current value, in plain words. */
  value: string
  /** A problem with this setting: shown in warning colour and stays visible while the row is closed. */
  issue?: string
  /** Start open (for example when the setting has a problem the user must fix). */
  children: ReactNode
}

/** A setting that opens in place. */
export function SettingRow({ icon, label, value, issue, children }: RowProps) {
  const group = useContext(GroupContext)
  const id = useId()
  const panelId = `${id}-panel`
  const [alone, setAlone] = useState(false)
  const open = group ? group.open === id : alone
  const toggle = (): void => (group ? group.setOpen(open ? null : id) : setAlone(!open))
  return (
    <li className={`setting${open ? ' setting--open' : ''}${issue ? ' setting--issue' : ''}`}>
      <button type="button" className="setting__head" aria-expanded={open} aria-controls={panelId} onClick={toggle}>
        <Icon name={icon} size={15} className="setting__icon" />
        <span className="setting__label">{label}</span>
        <span className="setting__value">{issue ?? value}</span>
        <Icon name="chevronRight" size={14} className="setting__chevron" />
      </button>
      <Collapse open={open} id={panelId}>
        <div className="setting__panel" role="group" aria-label={label}>
          {children}
        </div>
      </Collapse>
    </li>
  )
}

interface SwitchRowProps {
  icon: IconName
  label: string
  value: string
  checked: boolean
  onChange(checked: boolean): void
  disabled?: boolean
}

/** A setting that is just on or off: the switch sits on the line. */
export function SettingSwitch({ icon, label, value, checked, onChange, disabled }: SwitchRowProps) {
  const labelId = useId()
  return (
    <li className="setting setting--switch">
      <div className="setting__head setting__head--static">
        <Icon name={icon} size={15} className="setting__icon" />
        <span className="setting__label" id={labelId}>{label}</span>
        <span className="setting__value">{value}</span>
        <SwitchControl checked={checked} onChange={onChange} disabled={disabled} aria-labelledby={labelId} />
      </div>
    </li>
  )
}
