import { describe, expect, it } from 'vitest'
import { createIncrementalParser, parseMarkdown } from '../src/renderer/src/lib/markdown'

// Small deterministic PRNG so a failure is reproducible from its seed.
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const FRAGMENTS = [
  'A plain paragraph with **bold**, _em_ and `code`.',
  'A paragraph\nthat spans two lines.',
  '# Heading one',
  '### Heading three ###',
  '---',
  '```ts file=src/a.ts\nconst a = 1\n\nconst b = 2\n```',
  '~~~\nunfinished tilde fence\n\nstill inside',
  '```\nopen fence at the end\n\n- not a list here',
  '- tight one\n- tight two\n- tight three',
  '- loose one\n\n- loose two\n\n- loose three',
  '1. first\n2. second\n   - nested a\n   - nested b\n3. third',
  '- item with code\n\n  ```\n  a\n\n  b\n  ```\n\n  and more text',
  '> a quote\n> over two lines',
  '> quote\n\n> another quote',
  '| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |',
  '    indented text after a blank',
  '  - indented list start',
  '* star item\n\n    continuation of the star item',
  'Text right before a list\n- then the list'
]

function randomDoc(next: () => number): string {
  const parts: string[] = []
  const count = 2 + Math.floor(next() * 7)
  for (let i = 0; i < count; i++) {
    parts.push(FRAGMENTS[Math.floor(next() * FRAGMENTS.length)] ?? '')
    parts.push('\n'.repeat(1 + Math.floor(next() * 3)))
  }
  return parts.join('')
}

describe('createIncrementalParser', () => {
  it('equals a full parse for every prefix of random streamed documents', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const next = rng(seed)
      const doc = randomDoc(next)
      const parse = createIncrementalParser()
      let end = 0
      while (end < doc.length) {
        end = Math.min(doc.length, end + 1 + Math.floor(next() * 40))
        const prefix = doc.slice(0, end)
        expect(parse(prefix), `seed ${seed}: ${JSON.stringify(prefix)}`).toEqual(parseMarkdown(prefix))
      }
    }
  })

  it('handles Windows and old Mac line endings', () => {
    const parse = createIncrementalParser()
    const doc = 'one\r\n\r\ntwo\r\n\r\n- a\r- b\r\n\r\nthree'
    for (let i = 1; i <= doc.length; i++) expect(parse(doc.slice(0, i))).toEqual(parseMarkdown(doc.slice(0, i)))
  })

  it('starts over when the text is replaced rather than extended', () => {
    const parse = createIncrementalParser()
    parse('first\n\nsecond\n\nthird')
    expect(parse('other\n\ntext')).toEqual(parseMarkdown('other\n\ntext'))
    expect(parse('')).toEqual([])
  })

  it('reuses finished blocks as the same objects while the tail changes', () => {
    const parse = createIncrementalParser()
    const first = parse('# Title\n\nParagraph one\n\nstreaming tail')
    const second = parse('# Title\n\nParagraph one\n\nstreaming tail grows and grows')
    expect(second[0]).toBe(first[0])
    expect(second[1]).toBe(first[1])
    expect(second[2]).not.toBe(first[2])
  })

  it('never cuts inside a fenced block or across a loose list', () => {
    const parse = createIncrementalParser()
    const fenced = '```\nline\n\nafter blank inside the fence\n'
    expect(parse(fenced)).toEqual(parseMarkdown(fenced))
    const loose = '- a\n\n- b\n\n- c'
    expect(parse(loose)).toEqual(parseMarkdown(loose))
  })
})
