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
