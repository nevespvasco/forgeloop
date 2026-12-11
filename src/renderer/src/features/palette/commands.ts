import { useMemo, type ReactNode } from 'react'
import type { IconName } from '@/components/Icon'
import { navigate, useRoute, type FactoryTab, type Route } from '@/lib/router'
import { useAwaitingCount } from '@/state/runs'
import { useNewFactoryActions } from '@/features/factories/newFactory'
import { toggleTheme } from '@/state/theme'
import { useUi } from '@/state/ui'

export type PaletteGroup = 'Here' | 'Actions' | 'Go to' | 'Factories' | 'Runs'

export interface PaletteItem {
  id: string
  title: string
  group: PaletteGroup
  icon: IconName
  detail?: string
  /** Shown in place of `detail` (which is still what a search matches); a node, so a time can be a `RelativeTime`. */
  meta?: ReactNode
  /** Shown in place of `icon`: a run's status mark. */
  leading?: ReactNode
  shortcut?: string
  keywords?: string
  run(): void
}

type TopLevelRoute = Extract<Route, { page: 'home' | 'factories' | 'work' | 'history' | 'usage' | 'projects' | 'templates' | 'memory' | 'settings' }>

export const PAGE_SHORTCUTS: { route: TopLevelRoute; label: string; icon: IconName; key: string }[] = [
  // Home is new and takes a new key, so the keys people already know do not move.
  { route: { page: 'home' }, label: 'Home', icon: 'sparkles', key: 'mod+9' },
  { route: { page: 'factories' }, label: 'Factories', icon: 'layers', key: 'mod+1' },
  // Work is listed second in the sidebar but takes the new key, so the keys people already know do not move.
  { route: { page: 'work' }, label: 'Work', icon: 'inbox', key: 'mod+6' },
  { route: { page: 'history' }, label: 'History', icon: 'history', key: 'mod+2' },
  { route: { page: 'usage' }, label: 'Usage', icon: 'barChart', key: 'mod+8' },
  { route: { page: 'projects' }, label: 'Projects', icon: 'folder', key: 'mod+7' },
  { route: { page: 'templates' }, label: 'Templates', icon: 'grid', key: 'mod+3' },
  { route: { page: 'memory' }, label: 'Memory', icon: 'database', key: 'mod+4' },
  { route: { page: 'settings' }, label: 'Settings', icon: 'sliders', key: 'mod+5' }
]

/** Commands that do not depend on data: the same set backs the palette and the native menu. */
export function useStaticCommands(): PaletteItem[] {
  const actions = useNewFactoryActions()
  const openPalette = useUi((s) => s.openPalette)
  const setShortcutsOpen = useUi((s) => s.setShortcutsOpen)
  const setNewFactoryOpen = useUi((s) => s.setNewFactoryOpen)
  const toggleSidebar = useUi((s) => s.toggleSidebar)

  return useMemo<PaletteItem[]>(
    () => [
      { id: 'new-factory', title: 'New factory', group: 'Actions', icon: 'plus', shortcut: 'mod+n', keywords: 'create blank', run: () => setNewFactoryOpen(true) },
      { id: 'run-factory', title: 'Run factory…', group: 'Actions', icon: 'play', keywords: 'start execute', run: () => openPalette('run-factory') },
      { id: 'import-file', title: 'Import factory from file…', group: 'Actions', icon: 'upload', keywords: 'open json', run: () => void actions.fromFile() },
      { id: 'import-text', title: 'Import factory from pasted JSON…', group: 'Actions', icon: 'braces', keywords: 'paste', run: actions.fromText },
      { id: 'open-settings', title: 'Open settings', group: 'Actions', icon: 'sliders', shortcut: 'mod+,', keywords: 'preferences providers api key budget', run: () => navigate({ page: 'settings' }) },
      { id: 'open-models', title: 'Open model strategy settings', group: 'Actions', icon: 'sliders', keywords: 'models provider per step kind plan review recommended best fit codex gemini ollama claude', run: () => navigate({ page: 'settings', section: 'models' }) },
      { id: 'open-integrations', title: 'Open integration settings', group: 'Actions', icon: 'inbox', keywords: 'integrations github notion linear slack token connect', run: () => navigate({ page: 'settings', section: 'integrations' }) },
      { id: 'open-providers', title: 'Open providers (API keys)', group: 'Actions', icon: 'sliders', keywords: 'provider api key token add claude openai ollama codex gemini cli test connection price', run: () => navigate({ page: 'settings', section: 'providers' }) },
      { id: 'open-general', title: 'Open general settings (theme, history, memory)', group: 'Actions', icon: 'sliders', keywords: 'theme dark light scale zoom history memory schedules', run: () => navigate({ page: 'settings', section: 'general' }) },
      { id: 'open-context', title: 'Open context settings (ignored files)', group: 'Actions', icon: 'sliders', keywords: 'ignore env credentials files size project default', run: () => navigate({ page: 'settings', section: 'context' }) },
      { id: 'open-skills', title: 'Open skills settings', group: 'Actions', icon: 'sliders', keywords: 'skills import market github instructions', run: () => navigate({ page: 'settings', section: 'skills' }) },
      { id: 'open-about', title: 'Open About (data folder, secret storage)', group: 'Actions', icon: 'sliders', keywords: 'version data folder keychain storage secrets', run: () => navigate({ page: 'settings', section: 'about' }) },
      { id: 'import-project', title: 'Import factory from project folder…', group: 'Actions', icon: 'folder', keywords: '.factory flows committed repository', run: actions.fromProject },
      { id: 'open-setup', title: 'Open setup checklist', group: 'Actions', icon: 'clipboard', keywords: 'doctor check providers git keychain first run', run: () => navigate({ page: 'settings', section: 'setup' }) },
      { id: 'toggle-theme', title: 'Toggle theme', group: 'Actions', icon: 'sun', keywords: 'dark light appearance', run: toggleTheme },
      { id: 'toggle-sidebar', title: 'Toggle sidebar', group: 'Actions', icon: 'sidebar', shortcut: 'mod+b', run: toggleSidebar },
      { id: 'shortcuts', title: 'Show keyboard shortcuts', group: 'Actions', icon: 'help', shortcut: '?', keywords: 'help cheat sheet', run: () => setShortcutsOpen(true) },
      { id: 'go-decisions', title: 'Go to Needs you', group: 'Go to', icon: 'inbox', shortcut: 'g d', keywords: 'waiting approvals decisions answer inbox', run: () => navigate({ page: 'work', tab: 'decisions' }) },
      ...PAGE_SHORTCUTS.map<PaletteItem>((p) => ({
        id: `go-${p.route.page}`,
        title: `Go to ${p.label}`,
        group: 'Go to',
        icon: p.icon,
        shortcut: p.key,
        run: () => navigate(p.route)
      }))
    ],
    // `actions` is rebuilt every render but only closes over stable store setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [openPalette, setShortcutsOpen, setNewFactoryOpen, toggleSidebar]
  )
}

/** Case-insensitive token match; lower is better, -1 means no match. */
export function scoreMatch(query: string, text: string): number {
  const haystack = text.toLowerCase()
  let score = 0
  for (const token of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const index = haystack.indexOf(token)
    if (index === -1) return -1
    score += index === 0 || haystack[index - 1] === ' ' ? index : index + 20
  }
  return score
}

const FACTORY_TAB_LABEL: Record<FactoryTab, string> = { task: 'Task and runs', steps: 'Steps', model: 'Model strategy', skills: 'Skills', safety: 'Safety settings', schedule: 'Schedule' }

/**
 * Commands that only make sense where you are: the open factory's tabs, its history, and what is waiting for you.
 * They are plain navigation: anything that changes data stays behind its own button and confirmation.
 */
export function useContextCommands(): PaletteItem[] {
  const route = useRoute()
  const awaiting = useAwaitingCount()
  return useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = []
    if (awaiting > 0) {
      items.push({ id: 'here-decisions', title: `Answer what is waiting (${awaiting})`, group: 'Here', icon: 'inbox', shortcut: 'g d', keywords: 'approve approval decision needs you', run: () => navigate({ page: 'work', tab: 'decisions' }) })
    }
    if (route.page === 'factory') {
      const id = route.id
      for (const tab of Object.keys(FACTORY_TAB_LABEL) as FactoryTab[]) {
        if (tab === route.tab) continue
        items.push({ id: `here-tab-${tab}`, title: `This factory: ${FACTORY_TAB_LABEL[tab]}`, group: 'Here', icon: 'layers', keywords: 'tab open factory', run: () => navigate({ page: 'factory', id, tab }) })
      }
      items.push({ id: 'here-history', title: 'This factory: past runs', group: 'Here', icon: 'history', keywords: 'history runs', run: () => navigate({ page: 'history' }) })
    }
    if (route.page === 'history' && route.runId) {
      const runId = route.runId
      items.push({ id: 'here-run-copy-link', title: 'Copy a link to this run', group: 'Here', icon: 'copy', keywords: 'share url', run: () => void navigator.clipboard?.writeText(`${location.origin}${location.pathname}#/history/${encodeURIComponent(runId)}`) })
    }
    return items
  }, [route, awaiting])
}
