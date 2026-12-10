import { describe, expect, it } from 'vitest'
import type { FactoryTemplate } from '../src/shared/domain'
import { byCategory, defaultTab, groupTemplates } from '../src/renderer/src/features/templates/templateGroups'

const tpl = (id: string, extra: Partial<FactoryTemplate> = {}): FactoryTemplate =>
  ({ id, name: id, description: '', category: 'build', outline: [], steps: [], custom: false, ...extra }) as FactoryTemplate

const all = [
  tpl('plan', { description: 'Plan a feature' }),
  tpl('fix-bug', { category: 'fix' }),
  tpl('review', { category: 'quality' }),
  tpl('mine-a', { custom: true }),
  tpl('edited', { custom: true, replaces: 'review' })
]

describe('groupTemplates', () => {
  it('puts yours apart and keeps an edited built-in in Built-in', () => {
    const g = groupTemplates(all, null, '')
    expect(g.mine.map((t) => t.id)).toEqual(['mine-a'])
    expect(g.builtin.map((t) => t.id)).toEqual(['plan', 'fix-bug', 'review', 'edited'])
    expect(g.project).toEqual([])
  })

  it('lists the project templates in the project order', () => {
    const g = groupTemplates(all, { templateIds: ['review', 'plan'] }, '')
    expect(g.project.map((t) => t.id)).toEqual(['review', 'plan'])
  })

  it('searches every group at once', () => {
    const g = groupTemplates(all, { templateIds: ['plan'] }, 'plan')
    expect(g.project.map((t) => t.id)).toEqual(['plan'])
    expect(g.builtin.map((t) => t.id)).toEqual(['plan'])
    expect(g.mine).toEqual([])
  })
})

describe('defaultTab', () => {
  const g = (project: number, mine: number) => ({ project: all.slice(0, project), mine: all.slice(0, mine), builtin: all })
  it('prefers the project, then yours, then built-in', () => {
    expect(defaultTab(g(2, 1), true)).toBe('project')
    expect(defaultTab(g(2, 1), false)).toBe('mine')
    expect(defaultTab(g(0, 1), true)).toBe('mine')
    expect(defaultTab(g(0, 0), true)).toBe('builtin')
  })
})

describe('byCategory', () => {
  it('orders categories and skips empty ones', () => {
    expect(byCategory(all).map((g) => g.category)).toEqual(['build', 'fix', 'quality'])
  })
})
