import type { ReactNode } from 'react'
import { Icon, type IconName } from '@/components/Icon'

/** The head every gate panel shares: an icon, what is being asked in bold, and one muted line on what happens next. */
export function GatePanelHead({ icon, title, children }: { icon: IconName; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="gate-head">
      <Icon name={icon} size={16} />
      <strong>{title}</strong>
      {children ? <span className="muted">{children}</span> : null}
    </div>
  )
}
