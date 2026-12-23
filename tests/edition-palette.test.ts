import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AUTOPILOT_MARK } from '../src/shared/brand-marks'

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const own = read('src/editions/autopilot/renderer/src/styles/palette.css')
const shared = read('src/renderer/src/styles/tokens.css')
/** The colour a token has in the Autopilot window: its own, or the shared one it does not change. */
const token = (name: string): string => {
  const find = (css: string): string | undefined => new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(css)?.[1]
  const value = find(own) ?? find(shared)
  if (!value) throw new Error(`no ${name}`)
  return value.toLowerCase()
}
const luminance = (hex: string): number => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string): number => {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('the Autopilot palette', () => {
  it('acts in the colour of its own mark, not in the other app\'s', () => {
    expect(token('--accent')).toBe(AUTOPILOT_MARK.ringColor.toLowerCase())
    expect(shared).toContain('--accent: #f08a46')
  })
  it('keeps every text and state readable on every surface', () => {
    for (const surface of ['--bg', '--bg-elevated', '--bg-raised', '--bg-sunken'])
      for (const text of ['--text', '--text-muted', '--text-faint', '--accent', '--success', '--warning', '--error', '--info']) expect(contrast(token(text), token(surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5)
    for (const button of ['--accent', '--accent-strong']) expect(contrast(token('--accent-contrast'), token(button)), button).toBeGreaterThanOrEqual(4.5)
  })
})
