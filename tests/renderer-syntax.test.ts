import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const tokens = readFileSync(new URL('../src/renderer/src/styles/tokens.css', import.meta.url), 'utf8')

const hex = (name: string): string => {
  const m = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(tokens)
  expect(m, `${name} is a hex colour`).not.toBeNull()
  return (m as RegExpExecArray)[1] as string
}
const luminance = (color: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

describe('code syntax colours (ADR-0019, ADR-0084)', () => {
  const background = hex('--code-bg')

  it('are all readable on the code background: 4.5:1, like every text colour', () => {
    const colours: Record<string, string> = {
      plain: hex('--text'),
      keyword: hex('--syntax-keyword'),
      string: hex('--syntax-string'),
      number: hex('--syntax-number'),
      function: hex('--syntax-function'),
      // A comment is quiet but still text: it is the faint text colour, not a lighter grey of its own.
      comment: hex('--text-faint')
    }
    for (const [name, colour] of Object.entries(colours)) expect(contrast(colour, background), name).toBeGreaterThanOrEqual(4.5)
  })

  it('takes its comment colour from the faint text token', () => {
    expect(tokens).toMatch(/--syntax-comment:\s*var\(--text-faint\)/)
  })
})
