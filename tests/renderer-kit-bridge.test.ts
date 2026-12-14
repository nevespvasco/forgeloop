import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string): string => readFileSync(new URL(`../src/renderer/src/${p}`, import.meta.url), 'utf8')
const tokens = read('styles/tokens.css')
const bridge = read('styles/kit-bridge.css')
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

/** Every `--name:` declared in tokens.css, in any block. */
const defined = new Set([...tokens.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1] as string))
const declared = (css: string): string[] => [...stripComments(css).matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1] as string)

describe('kit bridge (ADR-0086)', () => {
  it('uses `@theme inline`, so kit utilities read the app variables directly', () => {
    expect(stripComments(bridge)).toMatch(/@theme inline\s*{/)
  })

  it('reads only variables that tokens.css defines, or that the bridge defines itself', () => {
    const own = new Set(declared(bridge))
    // A read with a fallback (`var(--in-y, 4px)`, the kit's per-element tuning properties) cannot be undefined.
    const used = [...stripComments(bridge).matchAll(/var\((--[a-z0-9-]+)\s*\)/g)].map((m) => m[1] as string)
    const missing = used.filter((name) => !defined.has(name) && !own.has(name))
    expect(missing).toEqual([])
  })

  it('holds no colour literal: colours come from tokens.css', () => {
    const css = stripComments(bridge)
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).not.toMatch(/\b(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch)\(/)
  })

  it('gives every colour the kit names a value', () => {
    // The kit ships its token list; a colour it adds and the bridge lacks would silently generate no utility.
    const kitTheme = new URL('../node_modules/@nevespvasco/dark-ui-kit/dist/theme.css', import.meta.url)
    if (!existsSync(kitTheme)) return
    const left = new Set(['--color-claude']) // another product's colour: deliberately not bridged
    const colours = declared(readFileSync(kitTheme, 'utf8')).filter((n) => n.startsWith('--color-'))
    const bridged = new Set(declared(bridge))
    expect(colours.filter((n) => !bridged.has(n) && !left.has(n))).toEqual([])
  })

  it('does not define the kit\'s font variables, so kit text uses the app fonts', () => {
    expect(declared(bridge)).not.toContain('--font-sans')
    expect(declared(bridge)).not.toContain('--font-mono')
  })
})
