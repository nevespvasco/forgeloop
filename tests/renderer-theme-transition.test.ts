import { afterEach, describe, expect, it, vi } from 'vitest'
import { coverRadius, setThemeAnimated } from '../src/renderer/src/lib/themeTransition'

interface FakeRoot {
  dataset: Record<string, string | undefined>
  animate: ReturnType<typeof vi.fn>
}

function fakeDom(options: { viewTransitions: boolean; reducedMotion?: boolean }) {
  const cancel = vi.fn()
  const root: FakeRoot = { dataset: { theme: 'dark' }, animate: vi.fn(() => ({ cancel })) }
  const startViewTransition = vi.fn((update: () => void) => {
    update()
    return { ready: Promise.resolve(), finished: Promise.resolve(), skipTransition: vi.fn() }
  })
  vi.stubGlobal('document', {
    documentElement: root,
    activeElement: null,
    body: {},
    ...(options.viewTransitions ? { startViewTransition } : {})
  })
  vi.stubGlobal('window', {
    innerWidth: 1000,
    innerHeight: 600,
    matchMedia: () => ({ matches: options.reducedMotion ?? false })
  })
  return { root, startViewTransition, cancel }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('theme transition', () => {
  it('covers the window from any origin', () => {
    expect(coverRadius(0, 0, 300, 400)).toBe(500)
    expect(coverRadius(300, 400, 300, 400)).toBe(500)
    expect(coverRadius(150, 200, 300, 400)).toBe(250)
  })

  it('switches instantly on first apply, without the API, or with reduced motion', () => {
    for (const setup of [
      { animate: false, viewTransitions: true },
      { animate: true, viewTransitions: false },
      { animate: true, viewTransitions: true, reducedMotion: true }
    ]) {
      const { root, startViewTransition } = fakeDom(setup)
      setThemeAnimated('light', setup.animate)
      expect(root.dataset.theme).toBe('light')
      expect(startViewTransition).not.toHaveBeenCalled()
    }
  })

  it('grows the new snapshot towards light and shrinks the old one towards dark', async () => {
    const { root, startViewTransition } = fakeDom({ viewTransitions: true })
    setThemeAnimated('light', true)
    expect(startViewTransition).toHaveBeenCalledOnce()
    expect(root.dataset.theme).toBe('light')
    await Promise.resolve()
    await Promise.resolve()
    expect(root.animate.mock.calls[0]?.[1]).toMatchObject({ pseudoElement: '::view-transition-new(root)' })

    setThemeAnimated('dark', true)
    await Promise.resolve()
    await Promise.resolve()
    expect(root.dataset.theme).toBe('dark')
    expect(root.animate.mock.calls[1]?.[1]).toMatchObject({ pseudoElement: '::view-transition-old(root)' })
  })

  it('cancels its clip and clears the marker once the transition is over', async () => {
    const { root, cancel } = fakeDom({ viewTransitions: true })
    setThemeAnimated('light', true)
    expect(root.dataset.themeTransition).toBe('grow')
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(cancel).toHaveBeenCalledOnce()
    expect(root.dataset.themeTransition).toBeUndefined()
  })

  it('does nothing when the theme is unchanged', () => {
    const { startViewTransition } = fakeDom({ viewTransitions: true })
    setThemeAnimated('dark', true)
    expect(startViewTransition).not.toHaveBeenCalled()
  })
})
