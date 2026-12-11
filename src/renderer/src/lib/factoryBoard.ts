import type { Factory, Project, RunStatus } from '@shared/domain'

/** What a card says about a factory, in the order it is worth the user's attention. */
export type BoardState = 'needs-you' | 'running' | 'failed' | 'draft' | 'scheduled' | 'idle'

export type BoardTab = 'all' | 'needs-you' | 'running' | 'failed' | 'scheduled' | 'drafts'
export type BoardSort = 'recent' | 'name' | 'last-run'

export const BOARD_TABS: readonly { id: BoardTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'needs-you', label: 'Needs you' },
  { id: 'running', label: 'Running' },
  { id: 'failed', label: 'Failed' },
  { id: 'scheduled', label: 'Scheduled' },
  { id: 'drafts', label: 'Drafts' }
]

export const BOARD_SORTS: readonly { id: BoardSort; label: string }[] = [
  { id: 'recent', label: 'Recent activity' },
  { id: 'name', label: 'Name' },
  { id: 'last-run', label: 'Last run' }
]

export interface BoardRun {
  status: RunStatus
  startedAt: number
}

type BoardFactory = Pick<Factory, 'id' | 'name' | 'description' | 'pinned' | 'updatedAt' | 'projectId' | 'steps' | 'schedule'>

/**
 * One state per factory. A run that waits for the user wins over everything, then one that runs, then a failure of the
 * last run. A factory with no step that can run is a draft. The task is not part of that, because a reusable factory takes its
 * task when it runs, and the provider is not either (the page says so once, above).
 */
export function factoryState(factory: BoardFactory, lastRun: BoardRun | undefined): BoardState {
  if (lastRun?.status === 'awaiting-approval') return 'needs-you'
  if (lastRun?.status === 'running') return 'running'
  if (lastRun?.status === 'failed') return 'failed'
  if (!factory.steps.some((s) => !s.disabled)) return 'draft'
  if (factory.schedule?.enabled) return 'scheduled'
  return 'idle'
}

function inTab(factory: BoardFactory, state: BoardState, tab: BoardTab): boolean {
  switch (tab) {
    case 'all':
      return true
    case 'drafts':
      return state === 'draft'
    case 'scheduled':
      // A scheduled factory that is running right now is still scheduled.
      return factory.schedule?.enabled === true
    default:
      return state === tab
  }
}

export interface BoardQuery {
  tab: BoardTab
  query: string
  /** Undefined means every project. */
  projectId?: string
  sort: BoardSort
}

export interface BoardEntry<F extends BoardFactory = BoardFactory> {
  factory: F
  lastRun: BoardRun | undefined
  state: BoardState
}

/** Tab counts ignore the tab itself but honour search and project, so a number says what the tab would show. */
export function boardCounts(entries: readonly BoardEntry[], query: Pick<BoardQuery, 'query' | 'projectId'>): Record<BoardTab, number> {
  const scoped = entries.filter((e) => matches(e.factory, query))
  const counts = {} as Record<BoardTab, number>
  for (const tab of BOARD_TABS) counts[tab.id] = scoped.filter((e) => inTab(e.factory, e.state, tab.id)).length
  return counts
}

function matches(factory: BoardFactory, query: Pick<BoardQuery, 'query' | 'projectId'>): boolean {
  if (query.projectId !== undefined && factory.projectId !== query.projectId) return false
  const words = query.query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = `${factory.name} ${factory.description}`.toLowerCase()
  return words.every((w) => haystack.includes(w))
}

function activity(entry: BoardEntry): number {
  return Math.max(entry.factory.updatedAt, entry.lastRun?.startedAt ?? 0)
}

export function sortBoard<F extends BoardFactory>(entries: readonly BoardEntry<F>[], sort: BoardSort): BoardEntry<F>[] {
  const out = [...entries]
  const pinned = (e: BoardEntry<F>): number => (e.factory.pinned ? 0 : 1)
  const byName = (a: BoardEntry<F>, b: BoardEntry<F>): number => a.factory.name.localeCompare(b.factory.name, undefined, { sensitivity: 'base' })
  out.sort((a, b) => {
    if (pinned(a) !== pinned(b)) return pinned(a) - pinned(b)
    if (sort === 'name') return byName(a, b)
    if (sort === 'last-run') {
      const x = a.lastRun?.startedAt ?? -1
      const y = b.lastRun?.startedAt ?? -1
      return y - x || byName(a, b)
    }
    return activity(b) - activity(a) || byName(a, b)
  })
  return out
}

export function filterBoard<F extends BoardFactory>(entries: readonly BoardEntry<F>[], q: BoardQuery): BoardEntry<F>[] {
  return sortBoard(entries.filter((e) => matches(e.factory, q) && inTab(e.factory, e.state, q.tab)), q.sort)
}

export interface BoardGroup<F extends BoardFactory = BoardFactory> {
  /** Project id, or `none` for factories whose project is unknown. */
  key: string
  name: string
  projectId?: string
  entries: BoardEntry<F>[]
}

/** Projects by name; entries keep the order they came in. Projects with nothing to show are left out. */
export function groupBoard<F extends BoardFactory>(entries: readonly BoardEntry<F>[], projects: readonly Pick<Project, 'id' | 'name'>[]): BoardGroup<F>[] {
  const known = new Map(projects.map((p) => [p.id, p]))
  const groups = new Map<string, BoardGroup<F>>()
  for (const entry of entries) {
    const project = entry.factory.projectId === undefined ? undefined : known.get(entry.factory.projectId)
    const key = project ? project.id : 'none'
    let group = groups.get(key)
    if (!group) {
      group = { key, name: project ? project.name : 'Needs a project', ...(project ? { projectId: project.id } : {}), entries: [] }
      groups.set(key, group)
    }
    group.entries.push(entry)
  }
  return [...groups.values()].sort((a, b) => {
    if (a.key === 'none') return 1
    if (b.key === 'none') return -1
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  })
}

export const BOARD_EMPTY: Record<BoardTab, { title: string; description: string }> = {
  all: { title: 'No matching factories', description: 'Nothing matches the search and project you chose.' },
  'needs-you': { title: 'Nothing needs you', description: 'A factory shows up here when a run waits for your approval.' },
  running: { title: 'Nothing is running', description: 'Runs that are in progress appear here.' },
  failed: { title: 'No failed runs', description: 'A factory whose last run failed appears here.' },
  scheduled: { title: 'Nothing is scheduled', description: 'Turn on a schedule in a factory’s settings to run it on its own.' },
  drafts: { title: 'No drafts', description: 'Factories that have no step yet appear here.' }
}
