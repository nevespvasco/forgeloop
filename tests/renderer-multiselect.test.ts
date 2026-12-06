import { describe, expect, it } from 'vitest'
import type { Factory, Project } from '../src/shared/domain'
import { buildProjectTree, visibleFactoryOrder } from '../src/renderer/src/lib/projectTree'
import { applySetupChange } from '../src/renderer/src/lib/factoryFlow'

const factory = (id: string, extra: Partial<Factory> = {}): Factory =>
  ({ id, name: id, description: '', inputHint: '', context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true }, steps: [], createdAt: 0, updatedAt: 0, pinned: false, ...extra }) as Factory
const project = (id: string, name: string): Project => ({ id, name, path: `/p/${name}`, createdAt: 0, updatedAt: 0, templateIds: [] }) as unknown as Project

describe('visibleFactoryOrder', () => {
  const projects = [project('a', 'Alpha'), project('b', 'Beta')]
  const factories = [factory('f1', { projectId: 'a', pinned: true }), factory('f2', { projectId: 'a' }), factory('f3', { projectId: 'b' }), factory('f4')]
  const tree = buildProjectTree(projects, factories)

  it('lists pinned first, then groups in order, each factory once', () => {
    expect(visibleFactoryOrder(tree, {})).toEqual(['f1', 'f2', 'f3', 'f4'])
  })
  it('skips factories in a folded group', () => {
    expect(visibleFactoryOrder(tree, { b: true })).toEqual(['f1', 'f2', 'f4'])
    expect(visibleFactoryOrder(tree, { none: true })).toEqual(['f1', 'f2', 'f3'])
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
