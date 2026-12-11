import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Icon } from '../src/renderer/src/components/Icon'
import { ICONS, type IconName } from '../src/renderer/src/lib/iconMap'

const names = Object.keys(ICONS) as IconName[]

describe('icons (ADR-0086)', () => {
  it('keeps the whole set the screens use', () => {
    expect(names).toHaveLength(70)
  })

  it('draws every name as an svg, decorative unless labelled', () => {
    for (const name of names) {
      const html = renderToStaticMarkup(createElement(Icon, { name }))
      expect(html, name).toMatch(/^<svg\b/)
      expect(html, name).toContain('aria-hidden="true"')
    }
    const labelled = renderToStaticMarkup(createElement(Icon, { name: 'search', 'aria-label': 'Search' }))
    expect(labelled).toContain('role="img"')
    expect(labelled).not.toContain('aria-hidden')
  })

  it('honours the size prop', () => {
    expect(renderToStaticMarkup(createElement(Icon, { name: 'plus', size: 20 }))).toContain('width="20"')
  })
})
