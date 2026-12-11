import { describe, expect, it } from 'vitest'
import type { MemoryEntry } from '../src/shared/domain'
import { memoryCategories, toKitMemory } from '../src/renderer/src/kit/memory'

const entry = (over: Partial<MemoryEntry>): MemoryEntry => ({ id: 'm1', scope: 'global', title: '', text: 'Use pnpm', pinned: false, createdAt: Date.UTC(2026, 11, 3, 12), ...over })

describe('memory for the kit', () => {
  it('lists global first, then each factory, and names a scope whose factory is gone', () => {
    const categories = memoryCategories([entry({ scope: 'gone' })], [{ id: 'f1', name: 'Release notes' }])
    expect(categories).toEqual([{ id: 'global', label: 'Global' }, { id: 'f1', label: 'Release notes' }, { id: 'gone', label: 'Deleted factory' }])
  })

  it('puts the title in front of the text and says where the note came from', () => {
    expect(toKitMemory(entry({ title: 'Package manager' }), 'en').text).toBe('Package manager: Use pnpm')
    expect(toKitMemory(entry({}), 'en').source).toBe('Written by you')
    expect(toKitMemory(entry({ source: { runId: 'r', path: 'a' } }), 'en').source).toBe('From a run')
    expect(toKitMemory(entry({}), 'en').date).toBe('Dec 3')
  })
})
