import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { SplitView } from '@/components/SplitView'

/** Where the open section puts its button: the page's one header, which stays mounted so its tabs keep the keyboard. */
export const SettingsActionsSlot = createContext<HTMLElement | null>(null)

export function SettingsActions({ children }: { children: ReactNode }) {
  const slot = useContext(SettingsActionsSlot)
  return slot ? createPortal(children, slot) : null
}

interface SplitProps {
  name: string
  detailLabel: string
  /** Where only one pane fits: which one. The other stays mounted, so nothing typed in it is lost. */
  showing: 'list' | 'detail'
  onBack(): void
  detail: ReactNode
  children: ReactNode
}

/** A list of things to set up, and the settings of the one that is selected. */
export function SettingsSplit({ name, detailLabel, showing, onBack, detail, children }: SplitProps) {
  return (
    <div className={`settings-split${showing === 'list' ? ' settings-split--list' : ''}`}>
      <SplitView name={`settings-${name}`} detailLabel={detailLabel} initial={64} onBack={onBack} detail={detail}>
        {children}
      </SplitView>
    </div>
  )
}

interface PaneProps {
  title: string
  /** What it is or how it is doing, under the title. */
  sub?: ReactNode
  action?: ReactNode
  hidden?: boolean
  children: ReactNode
}

/** The right pane of one thing: its name, then its settings. Hidden instead of unmounted, so half a form survives a look elsewhere. */
export function SettingsPane({ title, sub, action, hidden, children }: PaneProps) {
  return (
    <div className="settings-pane" hidden={hidden}>
      <div className="pane__head">
        <div className="pane__title">
          <h2 className="truncate">{title}</h2>
          {sub ? <p className="settings-pane__sub">{sub}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </div>
  )
}
