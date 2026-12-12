import { describe, expect, it } from 'vitest'

describe('project notes', () => {
  it('are read by every factory of that project and by no other', async () => {
    const { buildMemoryBlock } = await import('../src/core/memory')
    const entry = (scope: string, text: string) => ({ id: scope + text, scope, text, pinned: false, createdAt: 1, title: '' }) as never
    const entries = [entry('project:p1', 'use pnpm'), entry('project:p2', 'use yarn'), entry('global', 'be brief')]
    expect(buildMemoryBlock(entries, 'fac-new', 1000, 'p1')).toBe('- use pnpm\n- be brief')
    expect(buildMemoryBlock(entries, 'fac-new', 1000)).toBe('- be brief')
  })
})
