import type { RunStatus } from '@shared/domain'
import { StatusPill, statusLabel } from '@/components/Badge'

/** A run's state: a coloured tag only when it needs the eye (going, waiting, failed), plain words when it is simply over (ADR-0177). */
export function RunState({ status }: { status: RunStatus }) {
  if (status === 'running' || status === 'awaiting-approval' || status === 'failed') return <StatusPill status={status} />
  return <span className="run-state">{statusLabel(status)}</span>
}
