import type { Factory, WorkItem, WorkItemRef, WorkReason, WorkSource } from '@shared/domain'
import { workItemKey, workItemLabel } from '@shared/work'

/** The badge tone of an item's state, shared by the list and the detail so one item never has two colours. */
export function workStateTone(item: Pick<WorkItem, 'state'>): 'success' | 'info' | 'neutral' | 'accent' {
  const state = item.state.toLowerCase()
  if (state === 'open' || state === 'in progress') return 'success'
  if (state === 'merged') return 'accent'
  if (state === 'closed' || state === 'done') return 'neutral'
  return 'info'
}

/** Order of the inbox sections. An item is listed once, under the first reason that applies to it. */
export const REASON_ORDER: readonly WorkReason[] = ['review-requested', 'assigned', 'authored', 'mentioned', 'board']

export const REASON_LABEL: Record<WorkReason, string> = {
  'review-requested': 'Review requested',
  assigned: 'Assigned to me',
  authored: 'My pull requests',
  mentioned: 'Mentions',
  board: 'Notion board'
}

export interface WorkGroup {
  reason: WorkReason
  label: string
  items: WorkItem[]
}

export function primaryReason(item: Pick<WorkItem, 'reasons'>): WorkReason {
  return REASON_ORDER.find((r) => item.reasons.includes(r)) ?? 'mentioned'
}

export interface WorkFilter {
  /** Undefined or empty = every source. */
  sources?: ReadonlySet<WorkSource>
  text?: string
}

/** Case-insensitive match over title, repository / database, author, labels and the item number. */
export function filterWorkItems(items: readonly WorkItem[], filter: WorkFilter): WorkItem[] {
  const tokens = (filter.text ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  return items.filter((item) => {
    if (filter.sources && filter.sources.size > 0 && !filter.sources.has(item.ref.source)) return false
    if (tokens.length === 0) return true
    const haystack = [item.title, item.container, item.author, ...item.labels, workItemLabel(item.ref), item.state].join(' ').toLowerCase()
    return tokens.every((t) => haystack.includes(t))
  })
}

/** Sections in `REASON_ORDER`, newest first inside each, empty sections dropped. */
export function groupWorkItems(items: readonly WorkItem[]): WorkGroup[] {
  const buckets = new Map<WorkReason, WorkItem[]>()
  for (const item of items) {
    const reason = primaryReason(item)
    buckets.set(reason, [...(buckets.get(reason) ?? []), item])
  }
  return REASON_ORDER.filter((r) => buckets.has(r)).map((reason) => ({
    reason,
    label: REASON_LABEL[reason],
    items: [...(buckets.get(reason) ?? [])].sort((a, b) => b.updatedAt - a.updatedAt)
  }))
}

/** Template that suits an item best; factories made from it are preferred in the "run on this" picker. */
export function preferredTemplateId(ref: WorkItemRef): 'review-pull-request' | 'work-on-issue' {
  return ref.source === 'github' && ref.kind === 'pr' ? 'review-pull-request' : 'work-on-issue'
}

export function defaultFactoryId(ref: WorkItemRef, factories: readonly Factory[]): string | undefined {
  const wanted = preferredTemplateId(ref)
  return (factories.find((f) => f.templateId === wanted) ?? factories[0])?.id
}

const MAX_TASK_CHARS = 140

/** One editable line to start the run with. The model gets the full item through `{{item}}`, not through this. */
export function defaultTask(item: Pick<WorkItem, 'ref' | 'title'>): string {
  const label = workItemLabel(item.ref)
  const title = item.title.replace(/\s+/g, ' ').trim()
  const lead =
    item.ref.source === 'github'
      ? item.ref.kind === 'pr'
        ? `Review pull request ${label}`
        : `Work on issue ${label}`
      : item.ref.source === 'linear'
        ? `Work on issue ${label}`
        : item.ref.source === 'obsidian'
          ? 'Work on this note'
          : 'Work on this Notion page'
  const line = title ? `${lead}: ${title}` : lead
  return line.length > MAX_TASK_CHARS ? `${line.slice(0, MAX_TASK_CHARS - 1)}…` : line
}

/**
 * Only https endpoints (or plain http on this machine, for local test servers) may receive a token.
 * Mirrors the rule core enforces; this is only here to explain a bad value before it is saved.
 */
export function apiUrlProblem(value: string): string | undefined {
  const text = value.trim()
  if (text === '') return 'Enter the API address.'
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return 'That is not a valid address. Start it with https://.'
  }
  if (url.protocol === 'https:') return undefined
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]' || url.hostname.endsWith('.localhost')
  if (url.protocol === 'http:' && local) return undefined
  return 'Use an https:// address. Plain http is only allowed for localhost.'
}

/** Owners / organisations typed as a comma or space separated list. */
export function parseOwners(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((s) => s.trim().replace(/^@/, '')).filter(Boolean))]
}

/** Rough size of an item's text for the "what the model sees" preview. */
export function tokenEstimateLabel(chars: number): string {
  const tokens = Math.ceil(chars / 4)
  return tokens < 1000 ? `~${tokens} tokens` : `~${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k tokens`
}

/**
 * Idempotency key for starting a run on an item: `[\w.:-]` only, at most 100 characters.
 * `salt` must differ for every deliberate start (a per-panel random value plus a counter): the same key is
 * meant to be reused only for a double click or a retry of one start, and returns the run that start created.
 */
export function runRequestId(ref: WorkItemRef, salt: number | string): string {
  return `${workItemKey(ref).replace(/[^\w.:-]/g, '_')}:${salt}`.slice(-100)
}
