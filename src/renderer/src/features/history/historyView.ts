import { hotStore } from '@/state/hot'
import { NO_FILTERS, type HistoryFilters } from './historyFilters'

interface HistoryView {
  filters: HistoryFilters
  /** Selection mode: pick runs, then archive, delete or compare them together (ADR-0044). */
  selecting: boolean
  selected: ReadonlySet<string>
}

/** How the list was left, so coming back from a run finds the same search, filters and selection. Until the app closes. */
export const useHistoryView = hotStore<HistoryView>(import.meta.hot, 'historyView', () => ({ filters: NO_FILTERS, selecting: false, selected: new Set<string>() }))
