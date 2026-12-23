import { describe, expect, it } from 'vitest'
import type { Factory } from '../src/shared/domain'
import { sidebarFactories } from '../src/renderer/src/lib/projectTree'
import { applySetupChange } from '../src/renderer/src/lib/factoryFlow'

const factory = (id: string, extra: Partial<Factory> = {}): Factory =>
  ({ id, name: id, description: '', inputHint: '', context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true }, steps: [], createdAt: 0, updatedAt: 0, pinned: false, ...extra }) as Factory

describe('sidebarFactories', () => {
  it('lists the pinned ones when there are any, and never an archived one', () => {
    const list = [factory('f1', { pinned: true }), factory('f2'), factory('f3', { pinned: true, archivedAt: 1 })]
    expect(sidebarFactories(list)).toMatchObject({ pinned: true, items: [{ id: 'f1' }] })
  })
  it('lists the few that changed last when none is pinned', () => {
    const list = Array.from({ length: 9 }, (_, i) => factory(`f${i}`, { updatedAt: i }))
    expect(sidebarFactories(list)).toMatchObject({ pinned: false })
    expect(sidebarFactories(list).items.map((f) => f.id)).toEqual(['f8', 'f7', 'f6', 'f5', 'f4', 'f3'])
  })
})

describe('applySetupChange', () => {
  const base = factory('x', { steps: [{ id: 's1' }] as never })
  it('touches only the parts that were chosen', () => {
    expect(applySetupChange(base, {})).toEqual(base)
    expect(applySetupChange(base, { skills: ['a'] })).toMatchObject({ name: base.name, skills: ['a'], steps: base.steps })
  })
  it('replaces or appends steps', () => {
    const steps = [{ id: 's2' }] as never
    expect(applySetupChange(base, { steps: { steps, mode: 'replace' } }).steps.map((s) => s.id)).toEqual(['s2'])
    expect(applySetupChange(base, { steps: { steps, mode: 'append' } }).steps.map((s) => s.id)).toEqual(['s1', 's2'])
  })
  it('appends onto a factory with no steps', () => {
    const empty = factory('y', { steps: [] })
    expect(applySetupChange(empty, { steps: { steps: [{ id: 's2' }] as never, mode: 'append' } }).steps.map((s) => s.id)).toEqual(['s2'])
  })
})
