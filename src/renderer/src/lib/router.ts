import { useMemo, useSyncExternalStore } from 'react'

/** The setup tabs come first, in the order a factory is set up; Run and Schedule follow (ADR-0041). */
export type SetupTab = 'basics' | 'project' | 'task' | 'steps' | 'skills' | 'safety'
export type FactoryTab = SetupTab | 'run' | 'schedule'
export type SettingsSection = 'providers' | 'models' | 'integrations' | 'general' | 'new-factories' | 'context' | 'skills' | 'setup' | 'about'
export type WorkTab = 'inbox' | 'board'

export type Route =
  | { page: 'factories' }
  | { page: 'work'; tab?: WorkTab }
  | { page: 'factory'; id: string; tab: FactoryTab; runId?: string }
  /** `step` is a `StepRun.path` (or `input`) to scroll to and open, e.g. from a search hit. */
  | { page: 'history'; runId?: string; step?: string }
  | { page: 'templates' }
  | { page: 'memory' }
  | { page: 'settings'; section?: SettingsSection }

export const SETUP_TABS: readonly SetupTab[] = ['basics', 'project', 'task', 'steps', 'skills', 'safety']
export const FACTORY_TABS: readonly FactoryTab[] = [...SETUP_TABS, 'run', 'schedule']
/** Links from the Design and Context tabs, and from the one Setup page that followed them, keep working. */
const RETIRED_TABS: Readonly<Record<string, FactoryTab>> = { design: 'steps', context: 'project', setup: 'basics' }
const SECTIONS: readonly SettingsSection[] = ['providers', 'models', 'integrations', 'general', 'new-factories', 'context', 'skills', 'setup', 'about']
const WORK_TABS: readonly WorkTab[] = ['inbox', 'board']

export function parseHash(hash: string): Route {
  const [, page, a, b, c] = hash.replace(/^#/, '').split('/').map(decodeURIComponent)
  switch (page) {
    case 'factory': {
      if (!a) return { page: 'factories' }
      // The Setup page had sections (`/setup/safety`): the section is now the tab.
      const tab = (b === 'setup' ? SETUP_TABS.find((x) => x === c) : undefined) ?? FACTORY_TABS.find((t) => t === b) ?? (b ? RETIRED_TABS[b] : undefined) ?? 'run'
      return { page: 'factory', id: a, tab, ...(tab === 'run' && c ? { runId: c } : {}) }
    }
    case 'history':
      return { page: 'history', ...(a ? { runId: a } : {}), ...(a && b ? { step: b } : {}) }
    case 'work': {
      const tab = WORK_TABS.find((t) => t === a)
      return { page, ...(tab ? { tab } : {}) }
    }
    case 'settings': {
      const section = SECTIONS.find((x) => x === a)
      return { page, ...(section ? { section } : {}) }
    }
    case 'templates':
    case 'memory':
      return { page }
    default:
      return { page: 'factories' }
  }
}

export function routePath(route: Route): string {
  const enc = encodeURIComponent
  switch (route.page) {
    case 'factory':
      return `/factory/${enc(route.id)}/${route.tab}${route.runId ? `/${enc(route.runId)}` : ''}`
    case 'history':
      return `/history${route.runId ? `/${enc(route.runId)}${route.step ? `/${enc(route.step)}` : ''}` : ''}`
    case 'work':
      return `/work${route.tab ? `/${route.tab}` : ''}`
    case 'settings':
      return `/settings${route.section ? `/${route.section}` : ''}`
    default:
      return `/${route.page}`
  }
}

export function routeHref(route: Route): string {
  return `#${routePath(route)}`
}

export function navigate(route: Route, options?: { replace?: boolean }): void {
  const hash = routeHref(route)
  if (options?.replace) {
    window.history.replaceState(null, '', hash)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  } else {
    window.location.hash = hash
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

const getSnapshot = (): string => window.location.hash

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, getSnapshot)
  return useMemo(() => parseHash(hash), [hash])
}
