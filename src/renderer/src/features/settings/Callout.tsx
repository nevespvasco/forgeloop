import type { ReactNode } from 'react'
import { Icon, type IconName } from '@/components/Icon'

type CalloutTone = 'info' | 'warning' | 'error' | 'success'

const TONE_ICON: Record<CalloutTone, IconName> = { info: 'info', warning: 'alert', error: 'errorCircle', success: 'checkCircle' }

interface Props {
  tone: CalloutTone
  /** Defaults to the icon of the tone. */
  icon?: IconName
  /** `alert` for something that went wrong, `status` for a result, `note` for a standing remark. Left out, the box is plain content. */
  role?: 'alert' | 'status' | 'note'
  title?: ReactNode
  'aria-live'?: 'polite'
  children: ReactNode
}

/** A tinted note inside a card: an icon, an optional bold title and the text. The one place the Settings pages draw one. */
export function Callout({ tone, icon, role, title, children, ...rest }: Props) {
  return (
    <div className={`callout callout--${tone}`} role={role} aria-live={rest['aria-live']}>
      <Icon name={icon ?? TONE_ICON[tone]} size={16} />
      <div className="callout__body">
        {title ? <div className="callout__title">{title}</div> : null}
        {children}
      </div>
    </div>
  )
}
