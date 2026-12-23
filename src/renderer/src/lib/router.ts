import { useMemo, useSyncExternalStore } from 'react'

/** The tabs of a factory, in the order it is walked through. Task is also where it runs (ADR-0041, ADR-0046). */
export type FactoryTab = 'task' | 'steps' | 'model' | 'skills' | 'settings'
/** The parts of a factory's Settings tab, each a heading on that page a link can open at (ADR-0177). */
export type FactorySettingsPart = 'limits' | 'permissions' | 'schedule' | 'advanced'
export type SettingsSection = 'providers' | 'models' | 'integrations' | 'skills' | 'runs' | 'general'
/** The sections of a project, as tabs. Its factories come first. */
export type ProjectTab = 'factories' | 'files' | 'settings' | 'git'

export type Route =
  /** Where the app opens: a chat that drafts a factory, then what needs you (ADR-0082, ADR-0087). */
  | { page: 'home' }
  /** Everything that waits for an answer, and the follow-ups nobody dealt with (ADR-0177). */
  | { page: 'needs-you' }
  | { page: 'factories' }
  /** Issues, pull requests and notes to start from. */
  | { page: 'work' }
  /** `part` is only used by the Settings tab, `runId` only by the Task tab. */
  | { page: 'factory'; id: string; tab: FactoryTab; runId?: string; part?: FactorySettingsPart }
  /** `step` is a `StepRun.path` (or `input`) to scroll to and open, e.g. from a search hit. `board` shows the runs by state. */
  | { page: 'history'; runId?: string; step?: string; board?: true }
  /** `id` is the template being edited. */
  | { page: 'templates'; id?: string }
  /** `id` is the project being edited, `tab` the section shown (its factories when absent). */
  | { page: 'projects'; id?: string; tab?: ProjectTab }
  | { page: 'memory' }
  | { page: 'usage' }
  | { page: 'settings'; section?: SettingsSection }

export const FACTORY_TABS: readonly FactoryTab[] = ['task', 'steps', 'model', 'skills', 'settings']
export const FACTORY_SETTINGS_PARTS: readonly FactorySettingsPart[] = ['limits', 'permissions', 'schedule', 'advanced']
export const SETTINGS_SECTIONS: readonly SettingsSection[] = ['providers', 'models', 'integrations', 'skills', 'runs', 'general']
export const PROJECT_TABS: readonly ProjectTab[] = ['factories', 'files', 'settings', 'git']

/* Addresses that moved keep working: links in old messages, notifications and notes still open the right place. */
const RETIRED_TABS: Readonly<Record<string, FactoryTab>> = { design: 'steps', context: 'task', project: 'task', setup: 'task', basics: 'task', run: 'task' }
const RETIRED_PARTS: Readonly<Record<string, FactorySettingsPart>> = { safety: 'permissions', schedule: 'schedule' }
const RETIRED_SECTIONS: Readonly<Record<string, SettingsSection>> = { context: 'runs', 'new-factories': 'runs', setup: 'general', about: 'general' }
const RETIRED_PROJECT_TABS: Readonly<Record<string, ProjectTab>> = { overview: 'factories', workspace: 'settings' }

/** Looks a word from the address up in a table; words like `constructor` are not entries. */
const lookup = <T>(table: Readonly<Record<string, T>>, key: string | undefined): T | undefined => (key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined)

/** A malformed escape in a hand-typed address must not blank the window. */
function decode(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

export function parseHash(hash: string): Route {
  const [, page, a, b, c] = hash.replace(/^#/, '').split('/').map(decode)
  switch (page) {
    case 'factory': {
      if (!a) return { page: 'factories' }
      // The Setup page had sections (`/setup/safety`), and safety and schedule were a drawer of their own.
      const retiredPart = lookup(RETIRED_PARTS, b === 'setup' ? c : b)
      if (retiredPart) return { page: 'factory', id: a, tab: 'settings', part: retiredPart }
      const tab = (b === 'setup' ? FACTORY_TABS.find((x) => x === c) : undefined) ?? FACTORY_TABS.find((t) => t === b) ?? lookup(RETIRED_TABS, b) ?? 'task'
      const part = b === 'settings' ? FACTORY_SETTINGS_PARTS.find((x) => x === c) : undefined
      // A run is shown on the Task tab: `/task/<runId>`, or the retired `/run/<runId>`.
      return { page: 'factory', id: a, tab, ...((b === 'task' || b === 'run') && c ? { runId: c } : {}), ...(part ? { part } : {}) }
    }
    case 'history':
      if (a === 'board' && !b) return { page: 'history', board: true }
      return { page: 'history', ...(a ? { runId: a } : {}), ...(a && b ? { step: b } : {}) }
    case 'work':
      // Work had four tabs: what needs you and the follow-ups have a page, the board is a view of History.
      if (a === 'decisions' || a === 'followups') return { page: 'needs-you' }
      if (a === 'board') return { page: 'history', board: true }
      return { page }
    case 'settings': {
      const section = SETTINGS_SECTIONS.find((x) => x === a) ?? lookup(RETIRED_SECTIONS, a)
      return { page, ...(section ? { section } : {}) }
    }
    case 'projects': {
      const tab = PROJECT_TABS.find((t) => t === b) ?? lookup(RETIRED_PROJECT_TABS, b)
      return { page, ...(a ? { id: a } : {}), ...(a && tab && tab !== 'factories' ? { tab } : {}) }
    }
    case 'templates':
      return { page, ...(a ? { id: a } : {}) }
    case 'factories':
    case 'needs-you':
    case 'memory':
    case 'usage':
      return { page }
    default:
      return { page: 'home' }
  }
}

export function routePath(route: Route): string {
  const enc = encodeURIComponent
  switch (route.page) {
    case 'factory': {
      const last = route.tab === 'settings' ? route.part : route.runId
      return `/factory/${enc(route.id)}/${route.tab}${last ? `/${enc(last)}` : ''}`
    }
    case 'history':
      if (route.board) return '/history/board'
      return `/history${route.runId ? `/${enc(route.runId)}${route.step ? `/${enc(route.step)}` : ''}` : ''}`
    case 'projects':
      return `/projects${route.id ? `/${enc(route.id)}${route.tab && route.tab !== 'factories' ? `/${route.tab}` : ''}` : ''}`
    case 'templates':
      return `/templates${route.id ? `/${enc(route.id)}` : ''}`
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
