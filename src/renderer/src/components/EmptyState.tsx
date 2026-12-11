import type { ReactNode } from 'react'
import { EmptyState as KitEmptyState } from '@nevespvasco/dark-ui-kit'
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

/**
 * The kit's empty state, without its card. The `empty` class is a hook: feature CSS adds the entrance stagger, the faint
 * drifting grid behind a full-size one, and the heading that reveals word by word (a compact one just shows it).
 */
export function EmptyState({ icon, title, description, children, compact }: EmptyStateProps) {
  return (
    <KitEmptyState
      variant="bare"
      className={`empty${compact ? ' empty--compact' : ''}`}
      icon={<Icon name={icon} size={22} />}
      title={compact ? title : <TextReveal text={title} />}
      description={description}
      action={children}
    />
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
    <KitEmptyState
      variant="bare"
      role="alert"
      className={`empty empty--error${compact ? ' empty--compact' : ''}`}
      icon={<Icon name="alert" size={22} />}
      title={title}
      description={message}
      action={onRetry ? <Button icon="refresh" onClick={onRetry}>Retry</Button> : undefined}
    />
  )
}
