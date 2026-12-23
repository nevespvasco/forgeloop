import type { WorkBoard } from '@autopilot/shared/api'
import type { TaskPhase } from '@autopilot/shared/types'
import { shownId, sortTasks, statusOf } from './work'
import { sourceLabel } from '@autopilot/shared/source-label'

/**
 * Pure logic of the command menu (Ctrl/⌘+K): what can be found and in what order. Every entry only navigates, except
 * Pause autonomy, which is the safe direction of the one switch; resuming stays behind its own button.
 */

export type CommandView = 'work' | 'projects' | 'usage' | 'settings'

export type CommandTarget =
  | { kind: 'view'; view: CommandView }
  | { kind: 'task'; projectId: string; taskId: string }
  | { kind: 'project'; projectId: string }
  | { kind: 'pause' }

export type CommandGroup = 'Actions' | 'Tasks' | 'Projects' | 'Go to'
// Actions last, so Ctrl/⌘+K then Enter never pauses anything by accident.
export const COMMAND_GROUPS: readonly CommandGroup[] = ['Tasks', 'Projects', 'Go to', 'Actions']

export interface CommandEntry {
  id: string
  group: CommandGroup
  label: string
  hint?: string
  /** Searched along with the label and the hint, never shown. */
  keywords?: string
  phase?: TaskPhase
  target: CommandTarget
}

const VIEW_ENTRIES: { view: CommandView; label: string; keywords: string }[] = [
  { view: 'work', label: 'Work', keywords: 'board tasks inbox kanban' },
  { view: 'projects', label: 'Projects', keywords: 'setup repository folder add' },
  { view: 'usage', label: 'Usage', keywords: 'cost spend tokens limits' },
  { view: 'settings', label: 'Settings', keywords: 'preferences interface size erase about' }
]

/** Tasks listed before anything is typed; a query searches all of them. */
export const TASKS_UNFILTERED = 8
/** Most tasks listed for a query. */
export const TASKS_SHOWN = 30

export function commandEntries(board: Pick<WorkBoard, 'projects' | 'tasks' | 'paused'> | undefined): CommandEntry[] {
  const entries: CommandEntry[] = []
  const names = new Map(board?.projects.map((p) => [p.id, p.name]) ?? [])
  for (const task of sortTasks(board?.tasks ?? [])) {
    entries.push({
      id: `task:${task.projectId}/${task.taskId}`,
      group: 'Tasks',
      label: task.title,
      hint: [shownId(task.taskId), statusOf(task).label, names.get(task.projectId)].filter(Boolean).join(' · '),
      keywords: task.pullRequest ? `#${task.pullRequest.number} ${task.pullRequest.repo}` : '',
      phase: task.phase,
      target: { kind: 'task', projectId: task.projectId, taskId: task.taskId }
    })
  }
  for (const project of board?.projects ?? []) {
    entries.push({
      id: `project:${project.id}`,
      group: 'Projects',
      label: project.name,
      hint: [project.ready ? (project.enabled ? 'On' : 'Off') : 'Setup incomplete', sourceLabel(project.source)].join(' · '),
      keywords: project.path,
      target: { kind: 'project', projectId: project.id }
    })
  }
  for (const v of VIEW_ENTRIES) {
    entries.push({ id: `view:${v.view}`, group: 'Go to', label: v.label, keywords: v.keywords, target: { kind: 'view', view: v.view } })
  }
  if (board && !board.paused) {
    entries.push({ id: 'pause', group: 'Actions', label: 'Pause autonomy', hint: 'Stops starting and continuing work', keywords: 'stop halt emergency', target: { kind: 'pause' } })
  }
  return entries
}

/**
 * How well `query` matches `text`: every word must appear; lower is better, -1 is no match. A word that starts a word of
 * the text counts for its position, one found inside a word costs more.
 */
export function scoreMatch(query: string, text: string): number {
  const haystack = text.toLowerCase()
  let score = 0
  for (const token of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const index = haystack.indexOf(token)
    if (index === -1) return -1
    score += index === 0 || /[\s#/·-]/.test(haystack[index - 1] ?? '') ? index : index + 20
  }
  return score
}

/**
 * The entries to show for a query, best first within each group. With nothing typed the groups keep the menu's order; with a
 * query the group holding the best match comes first, so typing a project's name puts the project above its tasks.
 */
export function rankCommands(entries: readonly CommandEntry[], query: string): CommandEntry[] {
  const q = query.trim()
  const scored = entries
    .map((entry, order) => ({ entry, order, score: q ? scoreMatch(q, `${entry.label} ${entry.hint ?? ''} ${entry.keywords ?? ''}`) : 0 }))
    .filter((s) => s.score >= 0)
  const best = new Map<CommandGroup, number>()
  for (const s of scored) best.set(s.entry.group, Math.min(best.get(s.entry.group) ?? Infinity, s.score))
  const rank = (g: CommandGroup): number => (best.get(g) ?? 0) * COMMAND_GROUPS.length + COMMAND_GROUPS.indexOf(g)
  scored.sort((a, b) => rank(a.entry.group) - rank(b.entry.group) || a.score - b.score || a.order - b.order)
  const cap = q ? TASKS_SHOWN : TASKS_UNFILTERED
  let tasks = 0
  return scored.map((s) => s.entry).filter((e) => e.group !== 'Tasks' || ++tasks <= cap)
}
