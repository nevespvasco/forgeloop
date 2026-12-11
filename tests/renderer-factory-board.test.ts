import { describe, expect, it } from 'vitest'
import { boardCounts, factoryState, filterBoard, groupBoard, sortBoard, type BoardEntry, type BoardRun } from '../src/renderer/src/lib/factoryBoard'

type F = BoardEntry['factory']
const step = { id: 's', kind: 'prompt', name: 'S', prompt: 'x' } as unknown as F['steps'][number]

function factory(over: Partial<F> & { id: string }): F {
  return { name: over.id, description: '', pinned: false, updatedAt: 1, task: 'do it', steps: [step], projectId: 'p1', ...over } as F
}
function entry(f: F, lastRun?: BoardRun): BoardEntry {
  return { factory: f, lastRun, state: factoryState(f, lastRun) }
}

describe('factoryState', () => {
  it('puts a run that waits for the user first, then running, then failed', () => {
    const f = factory({ id: 'a', schedule: { enabled: true } as F['schedule'] })
    expect(factoryState(f, { status: 'awaiting-approval', startedAt: 1 })).toBe('needs-you')
    expect(factoryState(f, { status: 'running', startedAt: 1 })).toBe('running')
    expect(factoryState(f, { status: 'failed', startedAt: 1 })).toBe('failed')
  })
  it('calls a factory with no step that can run a draft, and the rest scheduled or idle', () => {
    expect(factoryState(factory({ id: 'a', steps: [] }), undefined)).toBe('draft')
    expect(factoryState(factory({ id: 'a', steps: [{ ...step, disabled: true } as F['steps'][number]] }), undefined)).toBe('draft')
    // The task is typed when a reusable factory runs, so it plays no part in being a draft.
    expect(factoryState(factory({ id: 'a' }), undefined)).toBe('idle')
    expect(factoryState(factory({ id: 'a', schedule: { enabled: true } as F['schedule'] }), { status: 'succeeded', startedAt: 1 })).toBe('scheduled')
    expect(factoryState(factory({ id: 'a' }), { status: 'succeeded', startedAt: 1 })).toBe('idle')
  })
})

describe('filterBoard and boardCounts', () => {
  const entries = [
    entry(factory({ id: 'a', name: 'Alpha', description: 'release notes' }), { status: 'awaiting-approval', startedAt: 5 }),
    entry(factory({ id: 'b', name: 'Beta', projectId: 'p2', schedule: { enabled: true } as F['schedule'] }), { status: 'running', startedAt: 9 }),
    entry(factory({ id: 'c', name: 'Gamma', steps: [] }))
  ]
  const base = { query: '', sort: 'name' as const }
  it('filters by tab, with Scheduled including a scheduled factory that is running', () => {
    expect(filterBoard(entries, { ...base, tab: 'needs-you' }).map((e) => e.factory.id)).toEqual(['a'])
    expect(filterBoard(entries, { ...base, tab: 'scheduled' }).map((e) => e.factory.id)).toEqual(['b'])
    expect(filterBoard(entries, { ...base, tab: 'drafts' }).map((e) => e.factory.id)).toEqual(['c'])
  })
  it('matches every search word against name and description, and filters by project', () => {
    expect(filterBoard(entries, { ...base, tab: 'all', query: 'alpha notes' }).map((e) => e.factory.id)).toEqual(['a'])
    expect(filterBoard(entries, { ...base, tab: 'all', projectId: 'p2' }).map((e) => e.factory.id)).toEqual(['b'])
  })
  it('counts what each tab would show under the same search and project', () => {
    expect(boardCounts(entries, { query: '' })).toMatchObject({ all: 3, 'needs-you': 1, running: 1, failed: 0, scheduled: 1, drafts: 1 })
    expect(boardCounts(entries, { query: '', projectId: 'p1' }).all).toBe(2)
  })
})

describe('sortBoard', () => {
  const a = entry(factory({ id: 'a', name: 'Alpha', updatedAt: 1 }), { status: 'succeeded', startedAt: 50 })
  const b = entry(factory({ id: 'b', name: 'Beta', updatedAt: 40 }))
  const c = entry(factory({ id: 'c', name: 'Gamma', pinned: true, updatedAt: 1 }))
  it('keeps pinned factories first in every order', () => {
    for (const sort of ['recent', 'name', 'last-run'] as const) expect(sortBoard([a, b, c], sort)[0]?.factory.id).toBe('c')
  })
  it('orders by the later of last edit and last run, by name, or by last run with never-run last', () => {
    expect(sortBoard([b, a], 'recent').map((e) => e.factory.id)).toEqual(['a', 'b'])
    expect(sortBoard([b, a], 'name').map((e) => e.factory.id)).toEqual(['a', 'b'])
    expect(sortBoard([b, a], 'last-run').map((e) => e.factory.id)).toEqual(['a', 'b'])
  })
})

describe('groupBoard', () => {
  it('groups by project name, keeps order inside a group and puts unknown projects last', () => {
    const entries = [
      entry(factory({ id: 'a', projectId: 'p2' })),
      entry(factory({ id: 'b', projectId: 'p1' })),
      entry(factory({ id: 'c', projectId: 'gone' })),
      entry(factory({ id: 'd', projectId: 'p2' }))
    ]
    const groups = groupBoard(entries, [{ id: 'p1', name: 'Zeta' }, { id: 'p2', name: 'Acme' }])
    expect(groups.map((g) => g.name)).toEqual(['Acme', 'Zeta', 'Needs a project'])
    expect(groups[0]?.entries.map((e) => e.factory.id)).toEqual(['a', 'd'])
  })
})
