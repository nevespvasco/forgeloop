import { describe, expect, it } from 'vitest'
import { commandEntries, rankCommands, scoreMatch, TASKS_UNFILTERED } from '../src/editions/autopilot/renderer/src/lib/command-menu'
import type { TaskRow } from '@autopilot/shared/types'
import type { WorkBoard } from '@autopilot/shared/api'

const row = (taskId: string, title: string, phase: TaskRow['phase'] = 'queued', projectId = 'p1'): TaskRow => ({ projectId, taskId, title, phase, updatedAt: 1 })
const board = (tasks: TaskRow[], paused = false): Pick<WorkBoard, 'projects' | 'tasks' | 'paused'> => ({
  projects: [
    { id: 'p1', name: 'Shop', path: '/home/me/shop', enabled: true, source: 'linear', ready: true },
    { id: 'p2', name: 'Docs site', path: '/home/me/docs', enabled: false, source: 'notion', ready: false }
  ],
  tasks,
  paused
})

describe('command menu', () => {
  it('lists tasks needing a person first, then projects, screens and the pause switch last, so Enter never pauses', () => {
    const ids = commandEntries(board([row('LIN-1', 'Add search'), row('LIN-2', 'Fix login', 'blocked')])).map((e) => e.id)
    expect(ids).toEqual(['task:p1/LIN-2', 'task:p1/LIN-1', 'project:p1', 'project:p2', 'view:work', 'view:projects', 'view:usage', 'view:settings', 'pause'])
    expect(rankCommands(commandEntries(board([])), '')[0]?.id).toBe('project:p1')
  })
  it('offers only Pause, never Resume: resuming autonomy stays behind its own button', () => {
    expect(commandEntries(board([], true)).some((e) => e.target.kind === 'pause')).toBe(false)
  })
  it('still offers the screens while the board loads', () => {
    expect(commandEntries(undefined).map((e) => e.group)).toEqual(['Go to', 'Go to', 'Go to', 'Go to'])
  })
  it('finds a task by its title, its id, its phase or its project, every word required', () => {
    const entries = commandEntries(board([row('LIN-1', 'Add search'), row('LIN-2', 'Fix login', 'blocked', 'p2')]))
    const find = (q: string): string[] => rankCommands(entries, q).filter((e) => e.group === 'Tasks').map((e) => e.label)
    expect(find('login')).toEqual(['Fix login'])
    expect(find('lin-1')).toEqual(['Add search'])
    expect(find('blocked docs')).toEqual(['Fix login'])
    expect(find('search nope')).toEqual([])
  })
  it('finds a project by its folder and a screen by a related word', () => {
    const entries = commandEntries(board([]))
    expect(rankCommands(entries, '/home/me/docs').map((e) => e.id)).toEqual(['project:p2'])
    expect(rankCommands(entries, 'cost').map((e) => e.id)).toEqual(['view:usage'])
  })
  it('puts the group with the best match first, so a project\'s name finds the project before its tasks', () => {
    const entries = commandEntries(board([row('LIN-1', 'Add search'), row('LIN-2', 'Shop banner')]))
    expect(rankCommands(entries, 'shop').map((e) => e.id)).toEqual(['task:p1/LIN-2', 'task:p1/LIN-1', 'project:p1'])
    const named = commandEntries(board([row('LIN-1', 'Add search', 'queued', 'p2')]))
    expect(rankCommands(named, 'docs').map((e) => e.id)).toEqual(['project:p2', 'task:p2/LIN-1'])
  })
  it('ranks a word start above a match inside a word', () => {
    expect(scoreMatch('log', 'fix login')).toBeLessThan(scoreMatch('log', 'catalog'))
    expect(scoreMatch('x', 'abc')).toBe(-1)
  })
  it('lists a few tasks before anything is typed and searches them all once something is', () => {
    const many = Array.from({ length: 20 }, (_, i) => row(`T-${i}`, `Task ${i}`))
    const entries = commandEntries(board(many))
    expect(rankCommands(entries, '').filter((e) => e.group === 'Tasks')).toHaveLength(TASKS_UNFILTERED)
    expect(rankCommands(entries, 'task 19').map((e) => e.label)).toEqual(['Task 19'])
  })
})
