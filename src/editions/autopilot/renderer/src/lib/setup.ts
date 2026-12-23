import { isProdBranch } from '@autopilot/shared/branch-guard'
import { appIssues } from '@autopilot/shared/task-app'
import { parseRepoPin } from '@autopilot/shared/skills-policy'
import { followUpTargetIssues } from '@autopilot/shared/follow-up-target'
import { sourceLabel } from '@autopilot/shared/source-label'
import type { ChecklistItem } from '@autopilot/shared/api'
import type { EditionProjectConfig, StateEvent } from '@autopilot/shared/types'
import { isIntegration, type ProjectTab, type Route } from './route'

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
  promoted: 'The change reached production. Optional: it is only seen when production is followed (Branches and merge). For example: released',
  blocked: 'Autopilot could not go on and needs you. For example: blocked'
}

/** The moments in the order of a task's life; `blocked` is the way out, drawn apart. */
export const FLOW_EVENTS: readonly StateEvent[] = ['taken', 'pr-opened', 'merged-integration', 'promoted']

/** "a, b ,, c" -> ["a","b","c"]. */
export function splitList(text: string): string[] {
  return [...new Set(text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean))]
}

export const joinList = (list: readonly string[]): string => list.join(', ')

export function setState(config: EditionProjectConfig, event: StateEvent, name: string): EditionProjectConfig {
  const stateMap = { ...config.stateMap }
  if (name.trim()) stateMap[event] = name.trim()
  else delete stateMap[event]
  return { ...config, stateMap }
}

/** The tabs of a project's page, in the order a person fills them in. */
export type SetupTab = ProjectTab
export const SETUP_TABS: readonly { id: SetupTab; label: string }[] = [
  { id: 'tasks', label: 'Tasks' },
  { id: 'merge', label: 'Branches and merge' },
  { id: 'environment', label: 'Environment' },
  { id: 'limits', label: 'Limits' },
  { id: 'advanced', label: 'Advanced' }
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
  if (!config.stateMap.taken) add('tasks', 'Choose the state a task moves to when work starts.')
  if (!branches.includes(config.integrationBranch)) add('merge', `The branch "${config.integrationBranch}" does not exist yet.`)
  if (isProdBranch(config.integrationBranch, config.prodBranches)) add('merge', 'The integration branch cannot be a production branch.')
  for (const text of appIssues(config.app)) add('environment', text)
  for (const pin of config.skillRepos) if (!parseRepoPin(pin)) add('advanced', `"${pin}" is not a pinned skill source. Use owner/repo@<full commit hash>.`)
  return issues
}

/** How many open issues each tab has, for the number on its label. */
export function issueCountByTab(issues: readonly SetupIssue[]): Record<SetupTab, number> {
  const counts: Record<SetupTab, number> = { tasks: 0, merge: 0, environment: 0, limits: 0, advanced: 0 }
  for (const issue of issues) counts[issue.tab]++
  return counts
}

/** One thing left to do before (or while) a project works by itself, and where it is done. */
export interface LeftItem {
  id: string
  text: string
  hint?: string
  /** The project cannot be switched on without it. The others are worth doing, and the project runs without them. */
  blocks: boolean
  /** Where its button goes; nothing when it is done outside the app. */
  to?: Route
}

const FORM_COVERS = new Set(['integration', 'ready', 'taken'])
const BLOCKS = new Set(['github', 'checks'])

/** The form's own gaps and the app's checklist as one list: what blocks first, nothing twice, what is fine left out. */
export function leftToDo(projectId: string, config: EditionProjectConfig, branches: readonly string[], checklist: readonly ChecklistItem[]): LeftItem[] {
  const form = formIssues(config, branches).map((i): LeftItem => ({ id: `form:${i.text}`, text: i.text, blocks: true, to: { view: 'projects', projectId, tab: i.tab } }))
  const found = checklist
    .filter((c) => !c.ok && !FORM_COVERS.has(c.id))
    .map((c): LeftItem => {
      const tool = c.id === 'checks' ? 'github' : c.id === 'source' ? config.source.kind : c.id === 'follow-ups' ? (config.followUpTarget?.kind ?? '') : c.id
      const to: Route | undefined = c.id === 'env' ? { view: 'projects', projectId, tab: 'environment' } : isIntegration(tool) ? { view: 'settings', tab: 'integrations', integration: tool } : undefined
      return { id: c.id, text: NOT_YET[c.id] ?? c.label, ...(c.hint && !/^Settings → Integrations\.?/.test(c.hint) && c.hint !== 'Settings → Integrations → GitHub.' ? { hint: c.hint } : {}), blocks: BLOCKS.has(c.id), ...(to ? { to } : {}) }
    })
  return [...form, ...found].sort((a, b) => Number(b.blocks) - Number(a.blocks))
}

/** The checklist names each thing as it is when done; a list of what is left has to say what to do. */
const NOT_YET: Record<string, string> = {
  github: 'Connect GitHub.',
  checks: 'Switch on following and fixing the checks of pull requests.',
  source: 'Connect the tool your tasks are in.',
  'follow-ups': 'Connect the tool new tasks go to.',
  typesafe: 'Connect TypeSafe (optional).',
  remote: 'The folder needs a git repository with a GitHub remote.',
  env: 'Give a value to the environment keys that are missing.'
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

/** One place on the way of a task through a project, and the part of the setup that decides it. */
export interface RouteStop {
  id: 'source' | 'branch' | 'checks' | 'pull-request' | 'approval' | 'merge' | 'production'
  title: string
  text: string
  tab: ProjectTab
}

/** The way every task of this project goes, in the words of its own settings, so what they add up to can be seen before it is saved. */
export function projectRoute(config: EditionProjectConfig): RouteStop[] {
  const into = config.integrationBranch || 'the integration branch'
  const people = [...config.reviewers.users, ...config.reviewers.teams]
  return [
    { id: 'source', title: sourceLabel(config.source.kind), text: config.readyStates.length ? `Tasks in ${config.readyStates.join(' or ')}` : 'No ready state yet', tab: 'tasks' },
    { id: 'branch', title: 'Own branch', text: `Cut from ${into}`, tab: 'merge' },
    { id: 'checks', title: 'Checks and reviews', text: `Up to ${config.maxFixAttempts} ${config.maxFixAttempts === 1 ? 'fix' : 'fixes'}`, tab: 'limits' },
    { id: 'pull-request', title: 'Pull request', text: `Into ${into}`, tab: 'merge' },
    { id: 'approval', title: config.mergeWithoutApproval ? 'Nobody approves' : 'A person approves', text: config.mergeWithoutApproval ? 'The checks decide' : people.length ? people.slice(0, 2).join(', ') + (people.length > 2 ? ` and ${people.length - 2} more` : '') : 'On GitHub', tab: 'merge' },
    { id: 'merge', title: config.mergeTrial ? 'Nothing is merged' : 'Merged', text: config.mergeTrial ? 'Trial: it only says what it would do' : `Into ${into}`, tab: 'merge' },
    { id: 'production', title: 'Production', text: `Never touched: ${config.prodBranches.join(', ')}`, tab: 'merge' }
  ]
}
