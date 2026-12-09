import type { ReactNode } from 'react'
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

export function Badge({ tone = 'neutral', icon, children, title }: BadgeProps) {
  return (
    <span className={`badge badge--${tone}`} title={title}>
      {icon ? <Icon name={icon} size={12} /> : null}
      {children}
    </span>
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

/** Status shown as color + icon + text, never color alone. */
export function StatusPill({ status }: { status: AnyStatus }) {
  const view = STATUS_VIEW[status]
  return (
    <span className={`badge badge--${view.tone} badge--pill`}>
      {view.icon === 'spinner' ? <Spinner size={12} /> : <Icon name={view.icon} size={12} />}
      {statusLabel(status)}
    </span>
  )
}
