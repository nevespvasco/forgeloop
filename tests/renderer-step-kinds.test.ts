import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { StepKindSchema } from '../src/shared/domain'
import { KIND_TONE } from '../src/renderer/src/lib/steps'
import { COLLAPSE_MS } from '../src/renderer/src/components/Collapse'

const read = (p: string): string => readFileSync(new URL(`../src/renderer/src/${p}`, import.meta.url), 'utf8')
const tokens = read('styles/tokens.css')
const components = read('styles/components.css')

/** The text of one theme block of tokens.css: `:root[data-theme='dark']` or `:root[data-theme='light']`. */
const block = (theme: 'dark' | 'light'): string => {
  const start = tokens.indexOf(`:root[data-theme='${theme}'] {`)
  expect(start).toBeGreaterThan(-1)
  return tokens.slice(start, tokens.indexOf('\n}', start))
}
const hex = (css: string, name: string): string => {
  const m = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css)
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

describe('step kind colours (ADR-0050)', () => {
  const tones = [...new Set(Object.values(KIND_TONE))]

  it('gives every step kind a tone', () => {
    for (const kind of StepKindSchema.options) expect(KIND_TONE[kind], kind).toBeTruthy()
    expect(Object.keys(KIND_TONE).sort()).toEqual([...StepKindSchema.options].sort())
  })

  it('defines each tone as a token in both themes and as a data-tone rule', () => {
    for (const tone of tones) {
      expect(block('dark')).toContain(`--kind-${tone}:`)
      expect(block('light')).toContain(`--kind-${tone}:`)
      expect(components).toContain(`[data-tone='${tone}'] { --kind: var(--kind-${tone}); }`)
    }
  })

  it('keeps every kind colour readable as an icon on the card surface, in both themes', () => {
    for (const theme of ['dark', 'light'] as const) {
      const css = block(theme)
      const surface = hex(css, '--bg-elevated')
      for (const tone of tones) expect(contrast(hex(css, `--kind-${tone}`), surface), `${theme} ${tone}`).toBeGreaterThanOrEqual(3)
    }
  })

  it('does not reuse the accent or a status colour for a kind', () => {
    for (const theme of ['dark', 'light'] as const) {
      const css = block(theme)
      const taken = ['--accent', '--success', '--warning', '--error', '--info'].map((n) => hex(css, n).toLowerCase())
      for (const tone of tones) expect(taken, `${theme} ${tone}`).not.toContain(hex(css, `--kind-${tone}`).toLowerCase())
    }
  })
})

describe('Collapse timing', () => {
  it('waits longer than the CSS transition before removing closed content', () => {
    const dur = /--dur-slow:\s*(\d+)ms/.exec(tokens)
    expect(dur).not.toBeNull()
    expect(COLLAPSE_MS).toBeGreaterThan(Number((dur as RegExpExecArray)[1]))
  })
})
