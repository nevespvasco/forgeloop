import { formatUsd } from '@shared/domain-helpers'
import type { Usage } from '@shared/domain'

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '–'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const totalSeconds = Math.round(ms / 1000)
  if (totalSeconds < 60) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, '0')}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
}

export function formatCount(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatDateTime(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function formatClock(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

export function formatRelative(ts: number, now = Date.now()): string {
  const diff = Math.max(0, now - ts)
  const minute = 60_000
  if (diff < minute) return 'just now'
  if (diff < 60 * minute) return `${Math.floor(diff / minute)}m ago`
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))}h ago`
  if (diff < 7 * 24 * 60 * minute) return `${Math.floor(diff / (24 * 60 * minute))}d ago`
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** "5m ago" for a past moment, "in 2h" for a future one. */
export function formatRelativeTo(ts: number, now = Date.now()): string {
  if (ts <= now) return formatRelative(ts, now)
  const diff = ts - now
  const minute = 60_000
  if (diff < minute) return 'in a moment'
  if (diff < 60 * minute) return `in ${Math.floor(diff / minute)}m`
  if (diff < 24 * 60 * minute) return `in ${Math.floor(diff / (60 * minute))}h`
  if (diff < 7 * 24 * 60 * minute) return `in ${Math.floor(diff / (24 * 60 * minute))}d`
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function formatUsage(usage: Usage): string {
  return `${formatCount(usage.inputTokens)} in · ${formatCount(usage.outputTokens)} out`
}

export function excerpt(text: string, max = 90): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`
}

/** Tooltip for every cost figure: the number is a sum over priced steps only. */
export const COST_TOOLTIP = 'Estimate; steps without pricing are not included'

/** Estimated cost as text, or undefined when no step had pricing. */
export function formatCost(usage: Pick<Usage, 'costUsd'> | undefined): string | undefined {
  return usage?.costUsd === undefined ? undefined : formatUsd(usage.costUsd)
}

/** Whole-run total tokens. */
export function totalTokens(usage: Pick<Usage, 'inputTokens' | 'outputTokens'>): number {
  return usage.inputTokens + usage.outputTokens
}
