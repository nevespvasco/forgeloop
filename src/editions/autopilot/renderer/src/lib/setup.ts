import { isProdBranch } from '@autopilot/shared/branch-guard'
import { appIssues } from '@autopilot/shared/task-app'
import { followUpTargetIssues } from '@autopilot/shared/follow-up-target'
import type { EditionProjectConfig, StateEvent } from '@autopilot/shared/types'

/** Pure helpers of the setup form: how text boxes turn into the config and back (ADR-0093). */

export const EVENT_LABEL: Record<StateEvent, string> = {
  taken: 'Work started',
  'pr-opened': 'Pull request opened',
  'merged-integration': 'Merged into the integration branch',
  promoted: 'Reached production',
  blocked: 'Blocked'
}

/** What each moment means, with an example of a value, as it is said under the box (ADR-0093). */
export const EVENT_HINT: Record<StateEvent, string> = {
  taken: 'Autopilot picked the task up. For example: in-progress',
  'pr-opened': 'The pull request is open and its checks are running. For example: in-review',
  'merged-integration': 'The change is merged into the integration branch. For example: done',
  promoted: 'The change reached production. Optional: it needs a signal in the Environment tab. For example: released',
  blocked: 'Autopilot could not go on and needs you. For example: blocked'
}

/** The moments in the order of a task's life; `blocked` is the way out, drawn apart. */
export const FLOW_EVENTS: readonly StateEvent[] = ['taken', 'pr-opened', 'merged-integration', 'promoted']

/** "a, b ,, c" -> ["a","b","c"]. */
export function splitList(text: string): string[] {
  return [...new Set(text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean))]
}

export const joinList = (list: readonly string[]): string => list.join(', ')

/** A box that may be left empty for "no limit": empty is `null`, a positive whole number is itself, anything else is the old value. */
export function parseLimit(text: string, previous: number | null): number | null {
  const t = text.trim()
  if (t === '') return null
  const n = Number(t)
  return Number.isInteger(n) && n >= 1 ? n : previous
}

export function parsePercent(text: string, previous: number): number {
  const n = Number(text.trim())
  return Number.isFinite(n) && n >= 0 && n <= 60 ? n / 100 : previous
}

export function setState(config: EditionProjectConfig, event: StateEvent, name: string): EditionProjectConfig {
  const stateMap = { ...config.stateMap }
  if (name.trim()) stateMap[event] = name.trim()
  else delete stateMap[event]
  return { ...config, stateMap }
}

/** The tabs of a project's setup, in the order a person fills them in. */
export type SetupTab = 'tasks' | 'states' | 'merge' | 'limits' | 'environment'
export const SETUP_TABS: readonly { id: SetupTab; label: string }[] = [
  { id: 'tasks', label: 'Tasks' },
  { id: 'states', label: 'Task states' },
  { id: 'merge', label: 'Branches and merge' },
  { id: 'limits', label: 'Limits' },
  { id: 'environment', label: 'Environment' }
]

export interface SetupIssue {
  tab: SetupTab
  text: string
}

/** What stops the switch from being turned on, as far as the form can tell, and the tab where it is fixed; the app checks again when it is saved. */
export function formIssues(config: EditionProjectConfig, branches: readonly string[]): SetupIssue[] {
  const issues: SetupIssue[] = []
  const add = (tab: SetupTab, text: string): void => void issues.push({ tab, text })
  if (config.source.kind === 'obsidian') {
    if (!config.source.vaultId) add('tasks', 'Choose the Obsidian vault of this project.')
    if (!config.source.folder?.trim()) add('tasks', 'Choose the folder of the task notes.')
    if (!config.source.assigneeField?.trim() || !config.source.assigneeValue?.trim()) add('tasks', 'Say whose notes to take: the assignee field and your name in it are required.')
  }
  for (const text of followUpTargetIssues(config)) add('tasks', text)
  if (config.readyStates.length === 0) add('tasks', 'Say which state of your tasks means "ready".')
  if (!config.stateMap.taken) add('states', 'Choose the state a task moves to when work starts.')
  if (!branches.includes(config.integrationBranch)) add('merge', `The branch "${config.integrationBranch}" does not exist yet.`)
  if (isProdBranch(config.integrationBranch, config.prodBranches)) add('merge', 'The integration branch cannot be a production branch.')
  for (const text of appIssues(config.app)) add('environment', text)
  return issues
}

/** How many open issues each tab has, for the number on its label. */
export function issueCountByTab(issues: readonly SetupIssue[]): Record<SetupTab, number> {
  const counts: Record<SetupTab, number> = { tasks: 0, states: 0, merge: 0, limits: 0, environment: 0 }
  for (const issue of issues) counts[issue.tab]++
  return counts
}

/** Who has to approve a pull request before it merges. */
export type MergeMode = 'approval' | 'solo'

export const mergeModeOf = (config: EditionProjectConfig): MergeMode => (config.mergeWithoutApproval ? 'solo' : 'approval')

export const setMergeMode = (config: EditionProjectConfig, mode: MergeMode): EditionProjectConfig => ({ ...config, mergeWithoutApproval: mode === 'solo' })

/** The path a task's status takes, as one line the person can read back: `status: ready → in-progress → in-review → done`. */
export function statePreview(config: EditionProjectConfig): string {
  const field = config.source.kind === 'obsidian' ? config.source.statusField || 'status' : 'status'
  const steps = [config.readyStates[0] ?? 'ready', ...FLOW_EVENTS.map((event) => config.stateMap[event])].filter((name): name is string => Boolean(name))
  return `${field}: ${steps.join(' → ')}`
}

/** A whole number box with a range: an empty or unreadable box keeps the old value, so a cleared box never becomes the minimum by accident. */
export function parseBounded(text: string, min: number, max: number, previous: number): number {
  const t = text.trim()
  if (t === '') return previous
  const n = Number(t)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : previous
}
