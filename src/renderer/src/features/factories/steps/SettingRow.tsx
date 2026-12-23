import { createContext, useContext, useId, useState, type ReactNode } from 'react'
import { Icon, type IconName } from '@/components/Icon'
import { Collapse } from 'aifactory-ui'

/*
 * An optional setting inside "Run the app": a line that names it and says its current value in plain words. Open it to change it (one row
 * open at a time). A step's own settings use components/MoreOptions.tsx.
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
        <h4 className="step-settings__title" id={headingId}>{label}</h4>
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
