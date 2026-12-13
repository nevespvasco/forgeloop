import { describe, expect, it } from 'vitest'
import { scanFences } from '../src/shared/fences'

const lines = (...l: string[]): string => l.join('\n')

describe('scanFences', () => {
  it('reads plain and tilde blocks in order', () => {
    const found = scanFences(lines('a', '```ts file=a.ts', 'one', '```', 'b', '~~~', 'two', '~~~'))
    expect(found.map((b) => [b.info, b.body, b.closed])).toEqual([
      ['ts file=a.ts', 'one', true],
      ['', 'two', true]
    ])
  })

  it('keeps an outer block of four fences whole around bare inner fences', () => {
    const [block] = scanFences(lines('````md file=R.md', '```', 'inner', '```', '````'))
    expect(block?.body).toBe('```\ninner\n```')
    expect(block?.recoveredNesting).toBe(false)
  })

  it('keeps a three-fence outer block whole around inner blocks that have an info string (the run that never converged)', () => {
    const md = lines('```md file=docs/d.md', '# Design', '```ts', 'type A = 1', '```', '## 7. Tray', 'more', '```', 'after')
    const [block, ...rest] = scanFences(md)
    expect(block?.closed).toBe(true)
    expect(block?.recoveredNesting).toBe(true)
    expect(block?.body).toBe('# Design\n```ts\ntype A = 1\n```\n## 7. Tray\nmore')
    expect(rest).toEqual([])
  })

  it('follows several levels of inner blocks', () => {
    const md = lines('```md file=a.md', '```ts', 'x', '```', '```json', '{}', '```', 'tail', '```')
    expect(scanFences(md)[0]?.body).toBe('```ts\nx\n```\n```json\n{}\n```\ntail')
  })

  it('reads again with the strict rule when an inner block is never closed', () => {
    const md = lines('```ts file=a.ts', 'code', '```bash', 'echo', '```')
    const [block] = scanFences(md)
    expect(block?.closed).toBe(true)
    expect(block?.recoveredNesting).toBe(false)
    expect(block?.body).toBe('code\n```bash\necho')
  })

  it('marks a block the text ends in as not closed', () => {
    const [block] = scanFences(lines('```ts file=a.ts', 'half', 'written'))
    expect(block).toMatchObject({ closed: false, body: 'half\nwritten', end: 2 })
  })

  it('does not close an outer block on a shorter fence or another character', () => {
    const [block] = scanFences(lines('````md', '```', '~~~', 'x', '````'))
    expect(block?.body).toBe('```\n~~~\nx')
  })

  it('does not take inline code for a fence', () => {
    expect(scanFences('```not a fence```')).toEqual([])
  })

  it('caps the depth and the size it reads', () => {
    const deep = lines('```md', ...Array.from({ length: 20 }, () => '```ts'), 'x', '```')
    expect(scanFences(deep)[0]?.closed).toBe(true)
    expect(scanFences(lines('```a', 'x', '```', '```b', 'y', '```'), { maxChars: 12 })).toHaveLength(1)
  })

  it('stays fast on a large answer that is full of inner blocks', () => {
    const body = Array.from({ length: 20_000 }, (_, i) => (i % 2 ? '```ts' : '```')).join('\n')
    const started = Date.now()
    scanFences(lines('```md file=a.md', body, '```'))
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
