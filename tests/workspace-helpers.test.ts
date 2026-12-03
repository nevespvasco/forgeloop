import { describe, expect, it } from 'vitest'
import { DEFAULT_BRANCH_PATTERN, MAX_BRANCH_CHARS, branchNameFor, itemLabel, slug, splitTitleAndBody } from '../src/shared/workspace-helpers'

const NOW = new Date(2026, 2, 5, 12, 0, 0) // 5 March 2026, local time

describe('branchNameFor', () => {
  it('fills the fixed tokens and nothing else', () => {
    expect(branchNameFor('forge/{factory}-{item}-{date}-{run}', { factory: 'Fix Bugs!', run: 'run_abc123xyz789', item: 'issue-12', now: NOW })).toBe('forge/fix-bugs-issue-12-20260305-xyz789')
  })
  it('uses a default pattern with the run id', () => {
    expect(DEFAULT_BRANCH_PATTERN).toContain('{run}')
    expect(branchNameFor(undefined, { factory: 'Ship it', run: 'run_k1abcdef' })).toBe('forgeloop/ship-it-abcdef')
    expect(branchNameFor('   ', { factory: 'Ship it', run: 'run_k1abcdef' })).toBe('forgeloop/ship-it-abcdef')
  })
  it('drops what a token leaves empty, so there are no double separators', () => {
    expect(branchNameFor('bot/{item}/{run}', { factory: 'x', run: 'run_zzzzzz' })).toBe('bot/zzzzzz')
    expect(branchNameFor('{factory}--{item}-{run}', { factory: 'x', run: 'run_zzzzzz' })).toBe('x-zzzzzz')
  })
  it('never lets anything git refuses through, whatever the pattern holds', () => {
    for (const pattern of ['../../etc/{run}', '-x/{run}', 'a b~c^d:e?f*g[h\\i/{run}', 'x/.lock/{run}', '@{u}/{run}', '/abs/{run}', 'a..b/{run}', 'ends.lock'] as const) {
      const name = branchNameFor(pattern, { factory: 'f', run: 'run_abcdef' })
      expect(name, pattern).toMatch(/^[A-Za-z0-9][A-Za-z0-9._/-]*[A-Za-z0-9]$/)
      expect(name).not.toMatch(/\.\.|\/\/|^-|\.lock(\/|$)|@\{/)
    }
  })
  it('is not tricked by a factory name or a long pattern', () => {
    const name = branchNameFor('{factory}/{run}', { factory: '../../x; rm -rf ~ `id` $(id)', run: 'run_abcdef' })
    expect(name).toBe('x-rm-rf-id-id/abcdef')
    expect(branchNameFor('a'.repeat(500), { factory: 'f', run: 'run_abcdef' }).length).toBeLessThanOrEqual(MAX_BRANCH_CHARS)
    expect(branchNameFor('!!!', { factory: 'f', run: 'run_abcdef' })).toBe('forgeloop/abcdef')
  })
})

describe('slug, itemLabel and splitTitleAndBody', () => {
  it('slugs to lower-case words', () => {
    expect(slug('  Héllo, Wörld!  ')).toBe('hello-world')
    expect(slug('a'.repeat(100), 10)).toBe('aaaaaaaaaa')
    expect(slug('---')).toBe('')
  })
  it('labels a GitHub item and nothing else', () => {
    expect(itemLabel({ ref: { source: 'github', kind: 'issue', number: 12 } })).toBe('issue-12')
    expect(itemLabel({ ref: { source: 'github', kind: 'pr', number: 7 } })).toBe('pr-7')
    expect(itemLabel({ ref: { source: 'notion' } })).toBe('')
    expect(itemLabel(undefined)).toBe('')
  })
  it('takes the first line as the title and the rest as the body', () => {
    expect(splitTitleAndBody('Add rate limiting\n\nAdds a limiter.\n- one\n')).toEqual({ title: 'Add rate limiting', body: 'Adds a limiter.\n- one' })
    expect(splitTitleAndBody('# Title: "Fix the cart"\nbody')).toEqual({ title: 'Fix the cart', body: 'body' })
    expect(splitTitleAndBody('Only a title')).toEqual({ title: 'Only a title', body: '' })
    expect(splitTitleAndBody('  \n')).toEqual({ title: '', body: '' })
  })
})
