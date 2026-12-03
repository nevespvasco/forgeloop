/**
 * Theme switch as a circle that grows from (or shrinks into) the point the user clicked.
 *
 * Dark → light: the light page grows out of the click point until it covers the window.
 * Light → dark: the light page shrinks back into the click point, uncovering the dark one.
 * Both are slow at the small end and fast at the large end, like a radius that grows by a power
 * of elapsed time.
 *
 * Built on the View Transitions API: the browser snapshots the page before and after the theme
 * attribute changes, and we only animate a `clip-path` on one of the two snapshots. Without the
 * API, or with reduced motion requested, the theme changes instantly.
 */

export type ResolvedTheme = 'dark' | 'light'

const DURATION_MS = 600
/**
 * Accelerating radius for the growing circle. A true exponential leaves the circle invisible for the
 * first half of the animation, which reads as lag after the click; a cubic keeps the shape and responds at once.
 */
const GROW_EASING = 'cubic-bezier(0.32, 0, 0.67, 0)'
/** Mirror image for the shrinking circle: fast while it is large, settling as it closes on the point. */
const SHRINK_EASING = 'cubic-bezier(0.33, 1, 0.68, 1)'
/** A click older than this is not what triggered the switch (palette, menu, OS change). */
const ORIGIN_TTL_MS = 1500

let lastPointer: { x: number; y: number; at: number } | undefined
let tracking = false

/** Remembers where the last click landed, so the circle starts under the control the user pressed. */
export function trackThemeOrigin(): void {
  if (tracking || typeof window === 'undefined') return
  tracking = true
  window.addEventListener(
    'pointerdown',
    (event) => {
      lastPointer = { x: event.clientX, y: event.clientY, at: performance.now() }
    },
    { capture: true, passive: true }
  )
}

function origin(): { x: number; y: number } {
  if (lastPointer && performance.now() - lastPointer.at < ORIGIN_TTL_MS) return lastPointer
  // Keyboard: start from the focused control; otherwise from the middle of the window.
  const focused = document.activeElement
  if (focused && focused !== document.body && typeof focused.getBoundingClientRect === 'function') {
    const rect = focused.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }
  return { x: window.innerWidth / 2, y: window.innerHeight / 2 }
}

/** Distance from the origin to the farthest corner: the circle that just covers the window. */
export function coverRadius(x: number, y: number, width: number, height: number): number {
  return Math.hypot(Math.max(x, width - x), Math.max(y, height - y))
}

const reducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches

let current: ViewTransition | undefined

/** Sets `<html data-theme>`, animating the change when it is a real switch and motion is welcome. */
export function setThemeAnimated(theme: ResolvedTheme, animate: boolean): void {
  const root = document.documentElement
  const set = (): void => {
    root.dataset.theme = theme
  }
  if (root.dataset.theme === theme) return
  if (!animate || typeof document.startViewTransition !== 'function' || reducedMotion()) {
    set()
    return
  }

  // A second switch mid-animation jumps the first one to its end and starts from there.
  current?.skipTransition()

  const { x, y } = origin()
  const radius = coverRadius(x, y, window.innerWidth, window.innerHeight)
  const toLight = theme === 'light'
  const small = `circle(0px at ${x}px ${y}px)`
  const large = `circle(${radius}px at ${x}px ${y}px)`

  // Growing: the new (light) page is drawn on top. Shrinking: the old (light) page must stay on top.
  root.dataset.themeTransition = toLight ? 'grow' : 'shrink'
  const transition = document.startViewTransition(set)
  current = transition

  let clip: Animation | undefined
  transition.ready
    .then(() => {
      clip = root.animate(
        { clipPath: toLight ? [small, large] : [large, small] },
        {
          duration: DURATION_MS,
          easing: toLight ? GROW_EASING : SHRINK_EASING,
          // Holds the end frame until the transition tears its snapshots down, then is cancelled below,
          // so a leftover clip never lands on the next switch's snapshots.
          fill: 'forwards',
          pseudoElement: toLight ? '::view-transition-new(root)' : '::view-transition-old(root)'
        }
      )
    })
    .catch(() => {
      /* skipped or the DOM update failed: the theme is already set */
    })

  void transition.finished.finally(() => {
    clip?.cancel()
    if (current === transition) {
      current = undefined
      delete root.dataset.themeTransition
    }
  })
}
