import { hotStore } from './hot'
import type { BoardSort, BoardTab } from '@/lib/factoryBoard'

/** What History opens with when it is reached from the sidebar's "Clean up runs…" (ADR-0044). Consumed once. */
export interface HistoryScope {
  projectId?: string
  factoryId?: string
  /** Show archived runs only. */
  archivedOnly?: boolean
  /** Start in selection mode. */
  select?: boolean
}

interface TreeState {
  /** Projects the user folded in the sidebar tree. Everything is open until it is folded. */
  collapsed: Record<string, true>
  /** The sidebar's "No project" group is folded the same way, under the key `none`. */
  toggle(key: string): void
  setOpen(key: string, open: boolean): void
  historyScope: HistoryScope | null
  setHistoryScope(scope: HistoryScope | null): void
  /** A project chosen in the sidebar's "New from template…": the Templates page opens with it selected. Consumed once. */
  templatesProjectId: string | null
  setTemplatesProject(id: string | null): void
  /** The dialog for archived projects and factories. */
  archivedOpen: boolean
  setArchivedOpen(open: boolean): void
  /** Factories picked in the sidebar with Cmd/Ctrl-click or Shift-click, to archive or delete together. */
  selected: Record<string, true>
  /** Where Shift-click extends a range from: the last factory clicked. */
  anchor: string | undefined
  setSelection(ids: Iterable<string>, anchor: string | undefined): void
  clearSelection(): void
  /** The factory being copied to another project, when the dialog is open. */
  copying: string | null
  setCopying(id: string | null): void
  /** How the Factories page is laid out. Kept here so it survives leaving the page. */
  board: BoardView
  setBoard(patch: Partial<BoardView>): void
}

export interface BoardView {
  tab: BoardTab
  sort: BoardSort
  groupByProject: boolean
  /** Undefined shows every project. */
  projectId: string | undefined
}

export const useTree = hotStore<TreeState>(import.meta.hot, 'tree', (set) => ({
  collapsed: {},
  toggle: (key) =>
    set((s) => {
      const next = { ...s.collapsed }
      if (next[key]) delete next[key]
      else next[key] = true
      return { collapsed: next }
    }),
  setOpen: (key, open) =>
    set((s) => {
      const next = { ...s.collapsed }
      if (open) delete next[key]
      else next[key] = true
      return { collapsed: next }
    }),
  historyScope: null,
  setHistoryScope: (historyScope) => set({ historyScope }),
  templatesProjectId: null,
  setTemplatesProject: (templatesProjectId) => set({ templatesProjectId }),
  archivedOpen: false,
  setArchivedOpen: (archivedOpen) => set({ archivedOpen }),
  selected: {},
  anchor: undefined,
  setSelection: (ids, anchor) => set({ selected: Object.fromEntries([...ids].map((id) => [id, true as const])), anchor }),
  clearSelection: () => set((s) => (Object.keys(s.selected).length === 0 && s.anchor === undefined ? s : { selected: {}, anchor: undefined })),
  copying: null,
  setCopying: (copying) => set({ copying }),
  board: { tab: 'all', sort: 'recent', groupByProject: false, projectId: undefined },
  setBoard: (patch) => set((s) => ({ board: { ...s.board, ...patch } }))
}))
