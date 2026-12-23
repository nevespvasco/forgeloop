import { useMemo } from 'react'
import type { IconName } from '@/components/Icon'
import { navigate, useRoute, type FactoryTab, type Route } from '@/lib/router'
import { useAwaitingCount } from '@/state/runs'
import { useNewFactoryActions } from '@/features/factories/newFactory'
import { useTree } from '@/state/tree'
import { useUi } from '@/state/ui'
import { useSibling } from '@/state/sibling'

export type PaletteGroup = 'Here' | 'Actions' | 'Go to' | 'Factories' | 'Runs'

export interface PaletteItem {
  id: string
  title: string
  group: PaletteGroup
  icon: IconName
  detail?: string
  shortcut?: string
  keywords?: string
  run(): void
}

type TopLevelRoute = Extract<Route, { page: 'home' | 'needs-you' | 'factories' | 'work' | 'history' | 'usage' | 'projects' | 'templates' | 'memory' | 'settings' }>

export const PAGE_SHORTCUTS: { route: TopLevelRoute; label: string; icon: IconName; key?: string }[] = [
  // Home is new and takes a new key, so the keys people already know do not move.
  { route: { page: 'home' }, label: 'Home', icon: 'sparkles', key: 'mod+9' },
  // Reached with g then d, like before it had a page of its own.
  { route: { page: 'needs-you' }, label: 'Needs you', icon: 'bell' },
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
      { id: 'run-factory', title: 'Run a factory…', group: 'Actions', icon: 'play', keywords: 'start execute', run: () => openPalette('run-factory') },
      { id: 'import-file', title: 'Import a factory from a file…', group: 'Actions', icon: 'upload', keywords: 'open json', run: () => void actions.fromFile() },
      { id: 'import-text', title: 'Import a factory from pasted JSON…', group: 'Actions', icon: 'braces', keywords: 'paste', run: actions.fromText },
      { id: 'open-settings', title: 'Settings', group: 'Actions', icon: 'sliders', shortcut: 'mod+,', keywords: 'preferences', run: () => navigate({ page: 'settings' }) },
      { id: 'open-providers', title: 'Settings: Providers', group: 'Actions', icon: 'sliders', keywords: 'provider api key token add claude openai ollama codex gemini cli test connection price limit daily', run: () => navigate({ page: 'settings', section: 'providers' }) },
      { id: 'open-models', title: 'Settings: Models', group: 'Actions', icon: 'sliders', keywords: 'model strategy preset level plan review recommended best fit', run: () => navigate({ page: 'settings', section: 'models' }) },
      { id: 'open-integrations', title: 'Settings: Integrations', group: 'Actions', icon: 'sliders', keywords: 'github notion linear slack obsidian typesafe sonarqube quality token connect', run: () => navigate({ page: 'settings', section: 'integrations' }) },
      { id: 'open-skills', title: 'Settings: Skills', group: 'Actions', icon: 'sliders', keywords: 'import market github instructions scan', run: () => navigate({ page: 'settings', section: 'skills' }) },
      { id: 'open-runs', title: 'Settings: Runs', group: 'Actions', icon: 'sliders', keywords: 'autonomy pause schedule defaults new factories ignore env credentials files size memory', run: () => navigate({ page: 'settings', section: 'runs' }) },
      { id: 'open-general', title: 'Settings: General', group: 'Actions', icon: 'sliders', keywords: 'setup checklist doctor scale size zoom history updates version data folder keychain secrets editors acp for each', run: () => navigate({ page: 'settings', section: 'general' }) },
      { id: 'import-project', title: 'Import a factory from a project folder…', group: 'Actions', icon: 'folder', keywords: '.factory flows committed repository', run: actions.fromProject },
      { id: 'open-sibling', title: 'Open Forgeloop Autopilot', group: 'Actions', icon: 'loop', shortcut: 'mod+shift+o', keywords: 'switch other app autonomous edition', run: () => void useSibling.getState().press() },
      { id: 'toggle-sidebar', title: 'Show or hide the sidebar', group: 'Actions', icon: 'sidebar', shortcut: 'mod+b', run: toggleSidebar },
      { id: 'shortcuts', title: 'Keyboard shortcuts', group: 'Actions', icon: 'help', shortcut: '?', keywords: 'help cheat sheet', run: () => setShortcutsOpen(true) },
      ...PAGE_SHORTCUTS.map<PaletteItem>((p) => ({
        id: `go-${p.route.page}`,
        title: p.label,
        group: 'Go to',
        icon: p.icon,
        ...(p.route.page === 'needs-you' ? { shortcut: 'g d', keywords: 'waiting approvals decisions answer follow-ups' } : { shortcut: p.key }),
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

const FACTORY_TAB_LABEL: Record<FactoryTab, string> = { task: 'Task', steps: 'Steps', model: 'Models', skills: 'Skills', settings: 'Settings' }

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
      items.push({ id: 'here-decisions', title: `Answer what is waiting (${awaiting})`, group: 'Here', icon: 'inbox', shortcut: 'g d', keywords: 'approve approval decision needs you', run: () => navigate({ page: 'needs-you' }) })
    }
    if (route.page === 'factory') {
      const id = route.id
      for (const tab of Object.keys(FACTORY_TAB_LABEL) as FactoryTab[]) {
        if (tab === route.tab) continue
        items.push({ id: `here-tab-${tab}`, title: `This factory: ${FACTORY_TAB_LABEL[tab]}`, group: 'Here', icon: 'layers', keywords: 'tab open factory', run: () => navigate({ page: 'factory', id, tab }) })
      }
      items.push({ id: 'here-history', title: 'This factory: past runs', group: 'Here', icon: 'history', keywords: 'history runs', run: () => {
        useTree.getState().setHistoryScope({ factoryId: id })
        navigate({ page: 'history' })
      } })
    }
    if (route.page === 'history' && route.runId) {
      const runId = route.runId
      items.push({ id: 'here-run-copy-link', title: 'Copy a link to this run', group: 'Here', icon: 'copy', keywords: 'share url', run: () => void navigator.clipboard?.writeText(`${location.origin}${location.pathname}#/history/${encodeURIComponent(runId)}`) })
    }
    return items
  }, [route, awaiting])
}
