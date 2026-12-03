import { describe, expect, it } from 'vitest'
import type { TreeNode } from '@shared/domain'
import { countIgnored, highlightParts, isGlobQuery, stopIgnoring, withoutIgnored } from '../src/renderer/src/lib/projectFiles'

describe('stopIgnoring', () => {
  it("removes the factory's own exclude, or switches a default off for the factory", () => {
    expect(stopIgnoring({ exclude: ['dist', 'tmp'] }, 'dist')).toEqual({ exclude: ['tmp'] })
    expect(stopIgnoring({ exclude: [] }, 'vendor/')).toEqual({ disabledDefaults: ['vendor/'] })
    expect(stopIgnoring({ exclude: [], disabledDefaults: ['.env'] }, 'vendor/')).toEqual({ disabledDefaults: ['.env', 'vendor/'] })
    expect(stopIgnoring({ exclude: [], disabledDefaults: ['vendor/'] }, 'vendor/')).toEqual({})
  })
})

describe('search helpers', () => {
  it('tells a glob from plain text', () => {
    expect(isGlobQuery('*.ts')).toBe(true)
    expect(isGlobQuery('a?')).toBe(true)
    expect(isGlobQuery('routes')).toBe(false)
  })

  it('splits a path around the first case-insensitive hit and leaves globs alone', () => {
    expect(highlightParts('src/routes/users.ts', 'ROUTES')).toEqual([
      { text: 'src/', hit: false },
      { text: 'routes', hit: true },
      { text: '/users.ts', hit: false }
    ])
    expect(highlightParts('routes', 'routes')).toEqual([{ text: 'routes', hit: true }])
    expect(highlightParts('src/a.ts', '*.ts')).toEqual([{ text: 'src/a.ts', hit: false }])
    expect(highlightParts('src/a.ts', 'zzz')).toEqual([{ text: 'src/a.ts', hit: false }])
    expect(highlightParts('src/a.ts', '  ')).toEqual([{ text: 'src/a.ts', hit: false }])
  })
})

describe('ignored entries in the tree', () => {
  const tree: TreeNode[] = [
    { name: 'src', path: 'src', type: 'dir', children: [{ name: 'a.ts', path: 'src/a.ts', type: 'file' }, { name: '.env', path: 'src/.env', type: 'file', ignoredBy: '.env' }] },
    { name: 'dist', path: 'dist', type: 'dir', children: [], ignoredBy: 'dist/' }
  ]

  it('counts them and can hide them at any depth', () => {
    expect(countIgnored(tree)).toBe(2)
    const visible = withoutIgnored(tree)
    expect(visible.map((n) => n.name)).toEqual(['src'])
    expect(visible[0]?.children?.map((n) => n.name)).toEqual(['a.ts'])
  })
})
