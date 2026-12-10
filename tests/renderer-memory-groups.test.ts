import { describe, expect, it } from 'vitest'
import type { MemoryEntry } from '../src/shared/domain'
import { LONG_NOTE_CHARS, charsForFactory, groupMemory, isLongNote } from '../src/renderer/src/lib/memoryGroups'
import { buildMemoryBlock } from '../src/core/memory'

let at = 0
const entry = (scope: string, text: string, patch: Partial<MemoryEntry> = {}): MemoryEntry => ({
  id: `m${++at}`,
  scope,
  title: '',
  text,
  pinned: false,
  createdAt: at,
  ...patch
})

const movies = { id: 'f-movies', name: 'Movies Request', projectName: 'Homelab', reads: true }
const api = { id: 'f-api', name: 'API fixes', reads: false }

describe('groupMemory', () => {
  it('puts global first, then each factory by name, then notes whose factory is gone', () => {
    const entries = [entry('f-movies', 'a'), entry('gone', 'b'), entry('global', 'c'), entry('f-api', 'd')]
    const groups = groupMemory(entries, [movies, api])
    expect(groups.map((g) => [g.kind, g.id])).toEqual([
      ['global', 'global'],
      ['factory', 'f-api'],
      ['factory', 'f-movies'],
      ['orphan', 'gone']
    ])
  })

  it('leaves out factories with no notes, and global too unless asked to keep it', () => {
    expect(groupMemory([entry('f-movies', 'a')], [movies, api]).map((g) => g.id)).toEqual(['f-movies'])
    expect(groupMemory([], [movies], true).map((g) => g.id)).toEqual(['global'])
  })

  it('orders each group pinned first, then newest first, as the run reads them', () => {
    const old = entry('global', 'old')
    const pinned = entry('global', 'pinned', { pinned: true, createdAt: 0 })
    const fresh = entry('global', 'fresh')
    const [global] = groupMemory([old, fresh, pinned], [])
    expect(global?.entries.map((e) => e.text)).toEqual(['pinned', 'fresh', 'old'])
  })
})

describe('charsForFactory', () => {
  it('counts what a run of that factory is offered: global plus its own, never another factory’s', () => {
    const entries = [entry('global', '12345'), entry('f-movies', '123'), entry('f-api', '1234567')]
    expect(charsForFactory(entries, 'f-movies')).toBe(8)
    expect(charsForFactory(entries, 'f-api')).toBe(12)
    expect(charsForFactory(entries, 'f-new')).toBe(5)
  })

  it('uses the same filter as the block the core builds', () => {
    const entries = [entry('global', 'shared'), entry('f-movies', 'mine'), entry('f-api', 'theirs')]
    const block = buildMemoryBlock(entries, 'f-movies', 10_000)
    expect(block).toContain('shared')
    expect(block).toContain('mine')
    expect(block).not.toContain('theirs')
  })
})

describe('isLongNote', () => {
  it('flags a note that reads like a run report, ignoring surrounding blank space', () => {
    expect(isLongNote({ text: 'x'.repeat(LONG_NOTE_CHARS) })).toBe(false)
    expect(isLongNote({ text: `  ${'x'.repeat(LONG_NOTE_CHARS)}\n\n` })).toBe(false)
    expect(isLongNote({ text: 'x'.repeat(LONG_NOTE_CHARS + 1) })).toBe(true)
  })
})
