import { NARROW_BREAKPOINT, parseSidebarPreference, resolveSidebarCollapsed, type SidebarPreference } from '@/lib/sidebar'
import { prefKey, readPref } from '@/lib/storageKeys'
import { hotStore } from './hot'

const SIDEBAR = 'sidebar'
const ALLOWANCE = 'allowance'

function readAllowanceMinimized(): boolean {
  try {
    return readPref(window.localStorage, ALLOWANCE) !== 'expanded'
  } catch {
    return true
  }
}

function writeAllowanceMinimized(minimized: boolean): void {
  try {
    window.localStorage.setItem(prefKey(ALLOWANCE), minimized ? 'minimized' : 'expanded')
  } catch {
    /* preference is optional */
  }
}

function readPreference(): SidebarPreference | undefined {
  try {
    return parseSidebarPreference(readPref(window.localStorage, SIDEBAR))
  } catch {
    return undefined
  }
}

function writePreference(preference: SidebarPreference): void {
  try {
    window.localStorage.setItem(prefKey(SIDEBAR), preference)
  } catch {
    /* preference is optional */
  }
}

const isNarrow = (): boolean => window.matchMedia(`(max-width: ${NARROW_BREAKPOINT - 0.02}px)`).matches

export type PaletteMode = 'all' | 'run-factory'

interface UiState {
  /** Effective state: the explicit user choice if there is one, otherwise collapsed below ~900px. */
  sidebarCollapsed: boolean
  /** The user's explicit choice, remembered across sessions. Undefined until they toggle the sidebar. */
  sidebarPreference: SidebarPreference | undefined
  narrowWindow: boolean
  /** The usage limits in the sidebar are one line until they are opened. Remembered across sessions. */
  allowanceMinimized: boolean
  paletteOpen: boolean
  paletteMode: PaletteMode
  shortcutsOpen: boolean
  newFactoryOpen: boolean
  importTextOpen: boolean
  projectFlowsOpen: boolean
  /** The project the factory being created goes into (ADR-0046); empty until the first step of "New factory" chose one. */
  newFactoryProjectId: string
  /** A factory just created or imported: its first tab shows the short "follow the tabs" note until dismissed. */
  guideFor: string | null
  /** Set by Ctrl/Cmd+Enter; the Task tab consumes it. */
  runRequest: { factoryId: string; nonce: number } | null
  toggleSidebar(): void
  toggleAllowance(): void
  /** Reported by the window-width listener in the shell. */
  setNarrowWindow(narrow: boolean): void
  openPalette(mode?: PaletteMode): void
  closePalette(): void
  setShortcutsOpen(open: boolean): void
  setNewFactoryOpen(open: boolean): void
  setImportTextOpen(open: boolean): void
  setProjectFlowsOpen(open: boolean): void
  setNewFactoryProjectId(id: string): void
  setGuideFor(factoryId: string | null): void
  requestRun(factoryId: string): void
  clearRunRequest(): void
}

const initialPreference = readPreference()
const initialNarrow = isNarrow()

export const useUi = hotStore<UiState>(import.meta.hot, 'ui', (set) => ({
  sidebarCollapsed: resolveSidebarCollapsed(initialPreference, initialNarrow),
  sidebarPreference: initialPreference,
  narrowWindow: initialNarrow,
  allowanceMinimized: readAllowanceMinimized(),
  paletteOpen: false,
  paletteMode: 'all',
  shortcutsOpen: false,
  newFactoryOpen: false,
  importTextOpen: false,
  projectFlowsOpen: false,
  newFactoryProjectId: '',
  guideFor: null,
  runRequest: null,
  toggleSidebar: () =>
    set((s) => {
      // Whatever the user sees now, they get the opposite, and that becomes their remembered choice.
      const sidebarPreference: SidebarPreference = s.sidebarCollapsed ? 'expanded' : 'collapsed'
      writePreference(sidebarPreference)
      return { sidebarPreference, sidebarCollapsed: sidebarPreference === 'collapsed' }
    }),
  toggleAllowance: () =>
    set((s) => {
      writeAllowanceMinimized(!s.allowanceMinimized)
      return { allowanceMinimized: !s.allowanceMinimized }
    }),
  setNarrowWindow: (narrowWindow) =>
    set((s) => (s.narrowWindow === narrowWindow ? s : { narrowWindow, sidebarCollapsed: resolveSidebarCollapsed(s.sidebarPreference, narrowWindow) })),
  openPalette: (mode = 'all') => set({ paletteOpen: true, paletteMode: mode }),
  closePalette: () => set({ paletteOpen: false }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  setGuideFor: (guideFor) => set({ guideFor }),
  // Opening the dialog starts over at the project step; closing it keeps the choice for the dialogs it leads to.
  setNewFactoryOpen: (newFactoryOpen) => set(newFactoryOpen ? { newFactoryOpen, newFactoryProjectId: '' } : { newFactoryOpen }),
  setImportTextOpen: (importTextOpen) => set({ importTextOpen }),
  setProjectFlowsOpen: (projectFlowsOpen) => set({ projectFlowsOpen }),
  setNewFactoryProjectId: (newFactoryProjectId) => set({ newFactoryProjectId }),
  requestRun: (factoryId) => set({ runRequest: { factoryId, nonce: Date.now() } }),
  clearRunRequest: () => set({ runRequest: null })
}))

/** Mirrors the window width into the store; mount once in the shell. */
export function watchWindowWidth(): () => void {
  const query = window.matchMedia(`(max-width: ${NARROW_BREAKPOINT - 0.02}px)`)
  const sync = (): void => useUi.getState().setNarrowWindow(query.matches)
  sync()
  query.addEventListener('change', sync)
  return () => query.removeEventListener('change', sync)
}
