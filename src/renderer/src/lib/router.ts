import { useMemo, useSyncExternalStore } from 'react'

/** The tabs, in the order a factory is walked through. Task is also where it runs (ADR-0041, ADR-0046). */
export type SetupTab = 'task' | 'steps' | 'model' | 'skills'
/** `safety` and `schedule` are not tabs: they open the factory settings drawer over the Task tab. */
export type FactoryTab = SetupTab | 'safety' | 'schedule'
export type SettingsSection = 'providers' | 'models' | 'integrations' | 'skills' | 'context' | 'new-factories' | 'general' | 'setup' | 'about'
export type WorkTab = 'decisions' | 'followups' | 'inbox' | 'board'
/** The sections of a project, as tabs. Overview is the default. */
export type ProjectTab = 'overview' | 'files' | 'workspace' | 'git'

export type Route =
  /** Where the app opens: a chat that drafts a factory, then what needs you (ADR-0082, ADR-0087). */
  | { page: 'home' }
  | { page: 'factories' }
  | { page: 'work'; tab?: WorkTab }
  | { page: 'factory'; id: string; tab: FactoryTab; runId?: string }
  /** `step` is a `StepRun.path` (or `input`) to scroll to and open, e.g. from a search hit. */
  | { page: 'history'; runId?: string; step?: string }
  /** `id` is the template being edited. */
  | { page: 'templates'; id?: string }
  /** `id` is the project being edited, `tab` the section shown (overview when absent). */
  | { page: 'projects'; id?: string; tab?: ProjectTab }
  | { page: 'memory' }
  | { page: 'usage' }
  | { page: 'settings'; section?: SettingsSection }

export const SETUP_TABS: readonly SetupTab[] = ['task', 'steps', 'model', 'skills']
export const FACTORY_TABS: readonly FactoryTab[] = [...SETUP_TABS, 'safety', 'schedule']
/** Links from the Design and Context tabs, and from the one Setup page that followed them, keep working. */
const RETIRED_TABS: Readonly<Record<string, FactoryTab>> = { design: 'steps', context: 'task', project: 'task', setup: 'task', basics: 'task', run: 'task' }
const SECTIONS: readonly SettingsSection[] = ['providers', 'models', 'integrations', 'skills', 'context', 'new-factories', 'general', 'setup', 'about']
const WORK_TABS: readonly WorkTab[] = ['decisions', 'followups', 'inbox', 'board']
export const PROJECT_TABS: readonly ProjectTab[] = ['overview', 'files', 'workspace', 'git']

export function parseHash(hash: string): Route {
  const [, page, a, b, c] = hash.replace(/^#/, '').split('/').map(decodeURIComponent)
  switch (page) {
    case 'factory': {
      if (!a) return { page: 'factories' }
      // The Setup page had sections (`/setup/safety`): the section is now the tab.
      const tab = (b === 'setup' ? FACTORY_TABS.find((x) => x === c) : undefined) ?? FACTORY_TABS.find((t) => t === b) ?? (b ? RETIRED_TABS[b] : undefined) ?? 'task'
      // A run is shown on the Task tab: `/task/<runId>`, or the retired `/run/<runId>`.
      return { page: 'factory', id: a, tab, ...((b === 'task' || b === 'run') && c ? { runId: c } : {}) }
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
    case 'projects': {
      const tab = PROJECT_TABS.find((t) => t === b)
      return { page, ...(a ? { id: a } : {}), ...(a && tab && tab !== 'overview' ? { tab } : {}) }
    }
    case 'templates':
      return { page, ...(a ? { id: a } : {}) }
    case 'factories':
      return { page: 'factories' }
    case 'memory':
    case 'usage':
      return { page }
    case '':
    case undefined:
    case 'home':
      return { page: 'home' }
    default:
      return { page: 'home' }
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
    case 'projects':
      return `/projects${route.id ? `/${enc(route.id)}${route.tab && route.tab !== 'overview' ? `/${route.tab}` : ''}` : ''}`
    case 'usage':
      return '/usage'
    case 'templates':
      return `/${route.page}${route.id ? `/${enc(route.id)}` : ''}`
    case 'settings':
      return `/settings${route.section ? `/${route.section}` : ''}`
    case 'home':
      return '/'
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
