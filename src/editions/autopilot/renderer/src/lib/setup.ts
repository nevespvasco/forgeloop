import type { EditionProjectConfig, StateEvent } from '@autopilot/shared/types'

/** Pure helpers of the setup form: how text boxes turn into the config and back (ADR-0093). */

export const EVENT_LABEL: Record<StateEvent, string> = {
  taken: 'Work started',
  'pr-opened': 'Pull request opened',
  'merged-integration': 'Merged into the integration branch',
  promoted: 'Reached production',
  blocked: 'Blocked'
}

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

/** What stops the switch from being turned on, as far as the form can tell; the app checks again when it is saved. */
export function formIssues(config: EditionProjectConfig, branches: readonly string[]): string[] {
  const issues: string[] = []
  if (config.source.kind === 'obsidian') {
    if (!config.source.vaultId) issues.push('Choose the Obsidian vault of this project.')
    if (!config.source.folder?.trim()) issues.push('Choose the folder of the task notes.')
    if (!config.source.assigneeField?.trim() || !config.source.assigneeValue?.trim()) issues.push('Say whose notes to take: the assignee field and your name in it are required.')
  }
  if (config.readyStates.length === 0) issues.push('Say which state of your tasks means "ready".')
  if (!config.stateMap.taken) issues.push('Choose the state a task moves to when work starts.')
  if (!branches.includes(config.integrationBranch)) issues.push(`The branch "${config.integrationBranch}" does not exist yet.`)
  if (config.prodBranches.includes(config.integrationBranch)) issues.push('The integration branch cannot be a production branch.')
  return issues
}
