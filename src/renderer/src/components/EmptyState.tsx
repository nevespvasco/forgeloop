import type { ReactNode } from 'react'
import { Button } from './Button'
import { Icon, type IconName } from './Icon'
import { TextReveal } from './TextReveal'

interface EmptyStateProps {
  icon: IconName
  title: string
  description?: string
  children?: ReactNode
  compact?: boolean
}

export function EmptyState({ icon, title, description, children, compact }: EmptyStateProps) {
  return (
    <div className={`empty${compact ? ' empty--compact' : ''}`}>
      <span className="empty__icon"><Icon name={icon} size={22} /></span>
      <h3 className="empty__title">{compact ? title : <TextReveal text={title} />}</h3>
      {description ? <p className="empty__description">{description}</p> : null}
      {children ? <div className="empty__actions">{children}</div> : null}
    </div>
  )
}

interface ErrorStateProps {
  title?: string
  message: string
  onRetry?(): void
  compact?: boolean
}

export function ErrorState({ title = 'Something went wrong', message, onRetry, compact }: ErrorStateProps) {
  return (
    <div className={`empty empty--error${compact ? ' empty--compact' : ''}`} role="alert">
      <span className="empty__icon"><Icon name="alert" size={22} /></span>
      <h3 className="empty__title">{title}</h3>
      <p className="empty__description">{message}</p>
      {onRetry ? (
        <div className="empty__actions">
          <Button icon="refresh" onClick={onRetry}>Retry</Button>
        </div>
      ) : null}
    </div>
  )
}
