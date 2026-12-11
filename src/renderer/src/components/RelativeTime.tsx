import { useNow } from '@/lib/clock'
import { formatDateTime, formatDuration, formatRelativeTo } from '@/lib/format'

/** A moment as "5m ago" or "in 2h", with the exact date and time on hover, in a `<time>` element. Follows the shared clock when `live`. */
export function RelativeTime({ at, live, className }: { at: number; live?: boolean; className?: string }) {
  return live ? <Live at={at} className={className} /> : <Static at={at} now={Date.now()} className={className} />
}

function Live({ at, className }: { at: number; className?: string }) {
  return <Static at={at} now={useNow()} className={className} />
}

function Static({ at, now, className }: { at: number; now: number; className?: string }) {
  return <time className={className} dateTime={new Date(at).toISOString()} title={formatDateTime(at)}>{formatRelativeTo(at, now)}</time>
}

/** A length of time in monospace, from the one formatter: "850ms", "4.2s", "3m 05s". */
export function Duration({ ms, className }: { ms: number | undefined; className?: string }) {
  if (ms === undefined) return <span className={className}>—</span>
  return <span className={`mono${className ? ` ${className}` : ''}`}>{formatDuration(ms)}</span>
}
