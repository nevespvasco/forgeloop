import { describe, expect, it } from 'vitest'
import { isFactoryNameTaken, normalizeFactoryName, uniqueFactoryName } from '../src/shared/domain-helpers'

const f = (id: string, name: string, projectId = 'p1') => ({ id, name, projectId })

describe('factory names are unique per project (ADR-0047)', () => {
  const all = [f('a', 'Release notes'), f('b', 'Bug triage'), f('c', 'Release notes', 'p2')]

  it('ignores case and the spaces around and inside a name', () => {
    expect(normalizeFactoryName('  Release   NOTES ')).toBe('release notes')
    expect(isFactoryNameTaken('release notes', all, 'p1')).toBe(true)
    expect(isFactoryNameTaken('  Release  Notes  ', all, 'p1')).toBe(true)
    expect(isFactoryNameTaken('Release notes 2', all, 'p1')).toBe(false)
  })

  it('only looks inside the project', () => {
    expect(isFactoryNameTaken('Bug triage', all, 'p2')).toBe(false)
    expect(isFactoryNameTaken('Release notes', all, 'p2')).toBe(true)
  })

  it('never counts the factory being renamed against itself', () => {
    expect(isFactoryNameTaken('Release notes', all, 'p1', 'a')).toBe(false)
    expect(isFactoryNameTaken('Bug triage', all, 'p1', 'a')).toBe(true)
  })

  it('suffixes a name that is taken, counting up', () => {
    expect(uniqueFactoryName('Fresh', all, 'p1')).toBe('Fresh')
    expect(uniqueFactoryName('Release notes', all, 'p1')).toBe('Release notes (copy)')
    const more = [...all, f('d', 'Release notes (copy)')]
    expect(uniqueFactoryName('Release notes', more, 'p1')).toBe('Release notes (copy 2)')
    // A copy of a copy does not stack suffixes.
    expect(uniqueFactoryName('Release notes (copy)', more, 'p1')).toBe('Release notes (copy 2)')
  })
})
