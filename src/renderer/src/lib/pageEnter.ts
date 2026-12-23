import { prefersReducedMotion } from './flip'
import type { Route } from './router'

const ENTER_ID = 'page-enter'

/** The pages in the order the sidebar lists them. A factory opens from the list of factories, so it lies just after it. */
const ORDER: readonly Route['page'][] = ['home', 'needs-you', 'factories', 'factory', 'work', 'history', 'projects', 'templates', 'memory', 'usage', 'settings']

/** Which side a page comes from: 1 is from the right, for a page further down the sidebar; -1 is from the left. */
export function enterFrom(from: Route['page'], to: Route['page']): 1 | -1 {
  return ORDER.indexOf(to) >= ORDER.indexOf(from) ? 1 : -1
}

/**
 * The one movement between pages: the new page slides a little from the side it lies on in the sidebar while it fades in, and nothing
 * inside it moves on its own. It animates the existing element rather than remounting it, so focus, scroll containers and the error
 * boundary are untouched. Reduced motion gets a fade only.
 */
export function playPageEnter(el: HTMLElement, side: 1 | -1): void {
  if (typeof el.animate !== 'function') return
  for (const animation of el.getAnimations()) if (animation.id === ENTER_ID) animation.cancel()
  const reduced = prefersReducedMotion()
  el.animate(
    reduced ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: `translateX(${side * 24}px)` }, { opacity: 1, transform: 'none' }],
    { id: ENTER_ID, duration: reduced ? 100 : 220, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
  )
}
