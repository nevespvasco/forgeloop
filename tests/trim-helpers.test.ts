import { describe, expect, it } from 'vitest'
import { trimChars, trimTrailingSlashes } from '@shared/paths'

describe('trimTrailingSlashes', () => {
  it('removes every slash at the end and nothing else', () => {
    expect(trimTrailingSlashes('https://api.example.com/v1///')).toBe('https://api.example.com/v1')
    expect(trimTrailingSlashes('/a/b')).toBe('/a/b')
    expect(trimTrailingSlashes('///')).toBe('')
    expect(trimTrailingSlashes('')).toBe('')
  })

  it('stays fast on a very long run of slashes followed by another character', () => {
    const text = `${'/'.repeat(200_000)}x`
    const started = Date.now()
    expect(trimTrailingSlashes(text)).toBe(text)
    expect(Date.now() - started).toBeLessThan(500)
  })
})

describe('trimChars', () => {
  const alphabet = ['-', '.', ' ', '/', 'a', 'b', '\n']
  const random = (seed: number) => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296
  const next = random(7)
  const samples = Array.from({ length: 500 }, () => Array.from({ length: Math.floor(next() * 9) }, () => alphabet[Math.floor(next() * alphabet.length)]).join(''))

  it('gives the same text as the patterns it replaces', () => {
    for (const text of samples) {
      expect(trimChars(text, '-')).toBe(text.replace(/^-+|-+$/g, ''))
      expect(trimChars(text, '-.', 'start')).toBe(text.replace(/^[-.]+/, ''))
      expect(trimChars(text, '-', 'end')).toBe(text.replace(/-+$/, ''))
      expect(trimChars(text, '-.')).toBe(text.replace(/^[-.]+|[-.]+$/g, ''))
      expect(trimChars(text, '. ')).toBe(text.replace(/^[. ]+/, '').replace(/[. ]+$/, ''))
      expect(trimChars(text, '-./', 'end')).toBe(text.replace(/[-./]+$/, ''))
      expect(trimChars(text, '\n', 'end')).toBe(text.replace(/\n+$/, ''))
    }
  })

  it('stays fast on a long run followed by another character', () => {
    const text = `${'-'.repeat(200_000)}x`
    const started = Date.now()
    expect(trimChars(text, '-', 'end')).toBe(text)
    expect(Date.now() - started).toBeLessThan(500)
  })
})
