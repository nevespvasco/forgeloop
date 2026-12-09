import { prefersReducedMotion } from './flip'

const ENTER_ID = 'page-enter'

/**
 * Plays the short rise-and-fade a page gets when the route changes. It animates the existing element rather than
 * remounting it, so focus, scroll containers and the error boundary are untouched. Reduced motion gets a fade only.
 */
export function playPageEnter(el: HTMLElement): void {
  if (typeof el.animate !== 'function') return
  for (const animation of el.getAnimations()) if (animation.id === ENTER_ID) animation.cancel()
  const reduced = prefersReducedMotion()
  el.animate(
    reduced ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }],
    { id: ENTER_ID, duration: reduced ? 100 : 200, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
  )
}
