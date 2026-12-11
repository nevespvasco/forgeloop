import type { ReactNode } from 'react'
import { Badge as KitBadge } from '@nevespvasco/dark-ui-kit'
import type { RunStatus, StepRunStatus } from '@shared/domain'
import { RUN_STATUS_LABEL, STEP_STATUS_LABEL } from '@/lib/runs'
import { Icon, type IconName } from './Icon'
import { Spinner } from './Spinner'

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'error' | 'info'

interface BadgeProps {
  tone?: Tone
  icon?: IconName
  children: ReactNode
  title?: string
}

/** The kit has no `accent` badge in the app's colours: an accent badge is the outlined neutral one (ADR-0019), made by `.badge--accent`. */
const KIT_VARIANT = { neutral: 'neutral', accent: 'neutral', success: 'success', warning: 'warning', error: 'danger', info: 'info' } as const

export function Badge({ tone = 'neutral', icon, children, title }: BadgeProps) {
  return (
    <KitBadge variant={KIT_VARIANT[tone]} icon={icon ? <Icon name={icon} size={12} /> : undefined} title={title} className={`badge${tone === 'accent' ? ' badge--accent' : ''}`}>
      {children}
    </KitBadge>
  )
}

type AnyStatus = RunStatus | StepRunStatus

const STATUS_VIEW: Record<AnyStatus, { tone: Tone; icon: IconName | 'spinner' }> = {
  pending: { tone: 'neutral', icon: 'circle' },
  running: { tone: 'info', icon: 'spinner' },
  'awaiting-approval': { tone: 'accent', icon: 'pause' },
  succeeded: { tone: 'success', icon: 'checkCircle' },
  failed: { tone: 'error', icon: 'errorCircle' },
  skipped: { tone: 'neutral', icon: 'skip' },
  cancelled: { tone: 'neutral', icon: 'ban' }
}

export function statusLabel(status: AnyStatus): string {
  return status in RUN_STATUS_LABEL ? RUN_STATUS_LABEL[status as RunStatus] : STEP_STATUS_LABEL[status as StepRunStatus]
}

/** Icon-only status marker with an accessible name, for dense lists. */
export function StatusIcon({ status }: { status: AnyStatus }) {
  const view = STATUS_VIEW[status]
  return (
    <span className={`status-icon status-icon--${view.tone}`} role="img" aria-label={statusLabel(status)} title={statusLabel(status)}>
      <span key={status} className="status-icon__glyph">
        {view.icon === 'spinner' ? <Spinner size={16} /> : <Icon name={view.icon} size={16} />}
      </span>
    </span>
  )
}

/** Status shown as colour + icon (or a pulsing dot while it runs) + text, never colour alone: the kit's badge. */
export function StatusPill({ status }: { status: AnyStatus }) {
  const view = STATUS_VIEW[status]
  const running = view.icon === 'spinner'
  return (
    <KitBadge
      variant={KIT_VARIANT[view.tone]}
      className={`status-pill${view.tone === 'accent' ? ' badge--accent' : ''}`}
      {...(running ? { pulse: true } : { icon: <Icon name={view.icon as IconName} size={12} /> })}
    >
      {statusLabel(status)}
    </KitBadge>
  )
}
