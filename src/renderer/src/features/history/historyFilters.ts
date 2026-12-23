import type { RunSearchHit, RunStatus, RunSummary } from '@shared/domain'

/** What the History list is narrowed to. Ids of factories and projects, never their text. */
export interface HistoryFilters {
  query: string
  status: RunStatus | ''
  projectId: string
  factoryId: string
  archived: 'hide' | 'only' | 'include'
}

export const NO_FILTERS: HistoryFilters = { query: '', status: '', projectId: '', factoryId: '', archived: 'hide' }

export const isFiltered = (f: HistoryFilters): boolean => f.query !== '' || f.status !== '' || f.projectId !== '' || f.factoryId !== '' || f.archived !== 'hide'

/** The same rules as the list, for the full-text hits: the search itself looks at every run (`live` knows the newest status). */
export function filterHits(hits: readonly RunSearchHit[], filters: HistoryFilters, live: Readonly<Record<string, RunSummary>>): RunSearchHit[] {
  return hits.filter(
    ({ run }) =>
      (filters.archived === 'include' || (filters.archived === 'only') === (run.archivedAt !== undefined)) &&
      (!filters.projectId || run.projectId === filters.projectId) &&
      (!filters.factoryId || run.factoryId === filters.factoryId) &&
      (!filters.status || (live[run.id]?.status ?? run.status) === filters.status)
  )
}

/** Runs under the day they started, newest first, as they come. A group with nothing in it is left out. */
export function groupByDay<T extends { startedAt: number }>(rows: readonly T[], now: number): { label: string; runs: T[] }[] {
  const midnight = new Date(now)
  midnight.setHours(0, 0, 0, 0)
  const daysBack = (days: number): number => new Date(midnight).setDate(midnight.getDate() - days)
  const groups = [
    { label: 'Today', from: midnight.getTime(), runs: [] as T[] },
    { label: 'Yesterday', from: daysBack(1), runs: [] as T[] },
    { label: 'Last 7 days', from: daysBack(6), runs: [] as T[] },
    { label: 'Older', from: -Infinity, runs: [] as T[] }
  ]
  for (const row of rows) groups.find((g) => row.startedAt >= g.from)?.runs.push(row)
  return groups.filter((g) => g.runs.length > 0).map(({ label, runs }) => ({ label, runs }))
}
