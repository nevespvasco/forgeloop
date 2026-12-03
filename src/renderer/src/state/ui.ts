import { NARROW_BREAKPOINT, parseSidebarPreference, resolveSidebarCollapsed, type SidebarPreference } from '@/lib/sidebar'
import { prefKey, readPref } from '@/lib/storageKeys'
import { hotStore } from './hot'

const SIDEBAR = 'sidebar'
/** Written by earlier versions as '1' / '0' on every toggle. */
const LEGACY_SIDEBAR = 'sidebar-collapsed'

function readPreference(): SidebarPreference | undefined {
  try {
    return parseSidebarPreference(readPref(window.localStorage, SIDEBAR), readPref(window.localStorage, LEGACY_SIDEBAR))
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
  paletteOpen: boolean
  paletteMode: PaletteMode
  shortcutsOpen: boolean
  newFactoryOpen: boolean
  importTextOpen: boolean
  projectFlowsOpen: boolean
  /** A factory just created without a project folder: its workspace opens the "choose a folder" first step. */
  folderSetupFor: string | null
  /** Set by Ctrl/Cmd+Enter; the Run tab consumes it. */
  runRequest: { factoryId: string; nonce: number } | null
  toggleSidebar(): void
  /** Reported by the window-width listener in the shell. */
  setNarrowWindow(narrow: boolean): void
  openPalette(mode?: PaletteMode): void
  closePalette(): void
  setShortcutsOpen(open: boolean): void
  setNewFactoryOpen(open: boolean): void
  setImportTextOpen(open: boolean): void
  setProjectFlowsOpen(open: boolean): void
  setFolderSetupFor(factoryId: string | null): void
  requestRun(factoryId: string): void
  clearRunRequest(): void
}

const initialPreference = readPreference()
const initialNarrow = isNarrow()

export const useUi = hotStore<UiState>(import.meta.hot, 'ui', (set) => ({
  sidebarCollapsed: resolveSidebarCollapsed(initialPreference, initialNarrow),
  sidebarPreference: initialPreference,
  narrowWindow: initialNarrow,
  paletteOpen: false,
  paletteMode: 'all',
  shortcutsOpen: false,
  newFactoryOpen: false,
  importTextOpen: false,
  projectFlowsOpen: false,
  folderSetupFor: null,
  runRequest: null,
  toggleSidebar: () =>
    set((s) => {
      // Whatever the user sees now, they get the opposite, and that becomes their remembered choice.
      const sidebarPreference: SidebarPreference = s.sidebarCollapsed ? 'expanded' : 'collapsed'
      writePreference(sidebarPreference)
      return { sidebarPreference, sidebarCollapsed: sidebarPreference === 'collapsed' }
    }),
  setNarrowWindow: (narrowWindow) =>
    set((s) => (s.narrowWindow === narrowWindow ? s : { narrowWindow, sidebarCollapsed: resolveSidebarCollapsed(s.sidebarPreference, narrowWindow) })),
  openPalette: (mode = 'all') => set({ paletteOpen: true, paletteMode: mode }),
  closePalette: () => set({ paletteOpen: false }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  setFolderSetupFor: (folderSetupFor) => set({ folderSetupFor }),
  setNewFactoryOpen: (newFactoryOpen) => set({ newFactoryOpen }),
  setImportTextOpen: (importTextOpen) => set({ importTextOpen }),
  setProjectFlowsOpen: (projectFlowsOpen) => set({ projectFlowsOpen }),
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
