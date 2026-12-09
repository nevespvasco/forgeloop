import { describe, expect, it } from 'vitest'
import type { SkillSummary } from '../src/shared/skills'
import { groupPacks, repoOf, reviewQueue } from '../src/renderer/src/features/skills/packs'

const skill = (name: string, over: Partial<SkillSummary> & { repo?: string; url?: string; commit?: string } = {}): SkillSummary => ({
  name,
  source: 'imported',
  description: '',
  sha256: 'a'.repeat(64),
  location: `imported/${name}`,
  fileCount: 1,
  bytes: 1,
  trusted: over.trusted ?? false,
  origin: { url: over.url ?? 'https://github.com/o/r/tree/abc/skills/x', commit: over.commit ?? 'abc1234', path: 'skills/x', importedAt: 1, ...(over.repo ? { repo: over.repo } : {}) }
})

describe('skill packs', () => {
  it('reads the repository from the record, else from the link, else nothing', () => {
    expect(repoOf(skill('a', { repo: 'x/y' }))).toBe('x/y')
    expect(repoOf(skill('a', { url: 'https://github.com/mattpocock/skills/tree/1fffdf0/skills/tdd' }))).toBe('mattpocock/skills')
    expect(repoOf({ ...skill('a'), origin: undefined })).toBeUndefined()
    expect(repoOf(skill('a', { url: 'not a link' }))).toBeUndefined()
  })

  it('groups by repository, sorts, counts what needs review and keeps unknown ones apart', () => {
    const list = [
      skill('zeta', { repo: 'o/b' }),
      skill('beta', { repo: 'o/a', trusted: true }),
      skill('alpha', { repo: 'o/a' }),
      { ...skill('odd'), origin: undefined }
    ]
    const { packs, loose } = groupPacks(list)
    expect(packs.map((p) => [p.repo, p.skills.map((s) => s.name), p.needsReview])).toEqual([
      ['o/a', ['alpha', 'beta'], 1],
      ['o/b', ['zeta'], 1]
    ])
    expect(loose.map((s) => s.name)).toEqual(['odd'])
  })

  it('pins a pack to the commit most of its skills share', () => {
    const { packs } = groupPacks([skill('a', { repo: 'o/a', commit: '1111111' }), skill('b', { repo: 'o/a', commit: '2222222' }), skill('c', { repo: 'o/a', commit: '2222222' })])
    expect(packs[0]?.commit).toBe('2222222')
  })

  it('queues only untrusted skills, pack by pack', () => {
    const queue = reviewQueue([skill('b', { repo: 'o/a' }), skill('a', { repo: 'o/a', trusted: true }), skill('c', { repo: 'o/a' })])
    expect(queue.map((s) => s.name)).toEqual(['b', 'c'])
  })
})
