import { describe, expect, it } from 'vitest'
import { MAX_FOLLOW_UPS_PER_STEP, inertBlock, inertInline, parseFollowUps, stripFollowUps } from '../src/shared/follow-ups'

const block = (json: unknown, info = 'followups'): string => `\`\`\`${info}\n${typeof json === 'string' ? json : JSON.stringify(json)}\n\`\`\``

describe('parseFollowUps', () => {
  it('reads the items of a well-formed block', () => {
    const text = `Done.\n\n${block([{ title: 'Add a test for the parser', detail: 'The edge case with empty input.', reason: 'Not part of this task.' }])}`
    expect(parseFollowUps(text)).toEqual([{ title: 'Add a test for the parser', detail: 'The edge case with empty input.', reason: 'Not part of this task.' }])
  })

  it('treats the block as hostile: caps, repeats, control characters and unknown shapes', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ title: `Task ${i}`, detail: 'x' }))
    expect(parseFollowUps(block(many))).toHaveLength(MAX_FOLLOW_UPS_PER_STEP)
    const items = parseFollowUps(block([
      { title: '  Fix\u0007 the\n  thing  ', detail: 'd'.repeat(5_000) },
      { title: 'Fix the thing', detail: 'again' },
      { title: '', detail: 'no title' },
      'a string',
      { title: 't'.repeat(500), detail: 42 }
    ]))
    expect(items.map((i) => i.title)).toEqual(['Fix the thing', 't'.repeat(120)])
    expect(items[0]?.detail).toHaveLength(2_000)
    expect(items[1]?.detail).toBe('')
  })

  it('reads the last well-formed block and ignores a broken one', () => {
    const text = `${block([{ title: 'First', detail: '' }])}\n\n${block('[not json')}`
    expect(parseFollowUps(text)).toEqual([{ title: 'First', detail: '' }])
    expect(parseFollowUps('no block here')).toEqual([])
  })
})

describe('stripFollowUps', () => {
  it('removes every followups block and keeps the rest of the answer, other fences included', () => {
    const text = `Changed the parser.\n\n${block([{ title: 'A', detail: '' }])}\n\n\`\`\`ts\nconst x = 1\n\`\`\`\n\nDone.`
    expect(stripFollowUps(text)).toBe('Changed the parser.\n\n```ts\nconst x = 1\n```\n\nDone.')
    expect(stripFollowUps('nothing to strip\n')).toBe('nothing to strip\n')
  })
})

describe('inert Markdown for GitHub', () => {
  it('puts one line in a code span long enough that the text cannot close it', () => {
    expect(inertInline('ping @octocat about #12')).toBe('`ping @octocat about #12`')
    expect(inertInline('a `b` c')).toBe('`` a `b` c ``')
    expect(inertInline('line\nbreak')).toBe('`line break`')
    expect(inertInline('')).toBe('')
  })

  it('puts text in a fence longer than any backtick run inside it', () => {
    expect(inertBlock('see [x](https://evil) @team')).toBe('```text\nsee [x](https://evil) @team\n```')
    expect(inertBlock('```\nbreak out\n```')).toBe('````text\n```\nbreak out\n```\n````')
  })
})
