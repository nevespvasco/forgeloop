import type { RunStatus } from '@shared/domain'
import { RUN_STATUS_LABEL } from './runs'

/** A set of History filters kept under a name. Ids of factories and projects, never their text. */
export interface SavedView {
  id: string
  name: string
  query: string
  status: RunStatus | ''
  factoryId: string
  projectId: string
  archived: 'hide' | 'only' | 'include'
}

export const MAX_VIEWS = 12
const STATUSES = new Set(['', 'running', 'awaiting-approval', 'succeeded', 'failed', 'cancelled'])
const ARCHIVED = new Set(['hide', 'only', 'include'])
const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.slice(0, max) : '')

export function parseViews(raw: string | null): SavedView[] {
  if (!raw) return []
  try {
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) return []
    const out: SavedView[] = []
    for (const item of value.slice(0, MAX_VIEWS)) {
      if (typeof item !== 'object' || item === null) continue
      const v = item as Record<string, unknown>
      const id = str(v.id, 40)
      const name = str(v.name, 80)
      if (!id || !name) continue
      const status = str(v.status, 30)
      const archived = str(v.archived, 10)
      out.push({
        id,
        name,
        query: str(v.query),
        status: (STATUSES.has(status) ? status : '') as SavedView['status'],
        factoryId: str(v.factoryId, 80),
        projectId: str(v.projectId, 80),
        archived: (ARCHIVED.has(archived) ? archived : 'hide') as SavedView['archived']
      })
    }
    return out
  } catch {
    return []
  }
}

/** Adds a view, or replaces the one with the same filters, keeping the newest `MAX_VIEWS`. */
export function addView(views: readonly SavedView[], view: SavedView): SavedView[] {
  const same = (a: SavedView): boolean => a.query === view.query && a.status === view.status && a.factoryId === view.factoryId && a.projectId === view.projectId && a.archived === view.archived
  return [...views.filter((v) => v.id !== view.id && !same(v)), view].slice(-MAX_VIEWS)
}

export const removeView = (views: readonly SavedView[], id: string): SavedView[] => views.filter((v) => v.id !== id)

/** A readable name from the filters: `Failed · Feature builder · "login"`. */
export function describeFilters(f: Omit<SavedView, 'id' | 'name'>, factoryName: (id: string) => string | undefined, projectName: (id: string) => string | undefined): string {
  const parts = [
    f.status ? RUN_STATUS_LABEL[f.status] : '',
    f.factoryId ? (factoryName(f.factoryId) ?? 'A factory') : '',
    f.projectId ? (projectName(f.projectId) ?? 'A project') : '',
    f.archived === 'only' ? 'Archived' : f.archived === 'include' ? 'With archived' : '',
    f.query ? `“${f.query.slice(0, 24)}”` : ''
  ].filter(Boolean)
  return parts.join(' · ') || 'All runs'
}
