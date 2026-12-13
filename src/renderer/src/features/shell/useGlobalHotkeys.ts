import { useEffect } from 'react'
import { isTypingTarget, matchShortcut, sequenceStep, shortcutMayStartRun } from '@/lib/hotkeys'
import { navigate, type Route } from '@/lib/router'
import { useUi } from '@/state/ui'
import { useSibling } from '@/state/sibling'
import { SIBLING_SHORTCUT } from './SiblingButton'
import { PAGE_SHORTCUTS } from '@/features/palette/commands'

/** A modal is open, or a menu is: either one owns the keyboard. */
const modalOpen = (): boolean => (document.getElementById('root')?.hasAttribute('inert') ?? false) || document.querySelector('[role="menu"], [role="dialog"]') !== null

function moveListFocus(direction: 1 | -1): void {
  const items = [...document.querySelectorAll<HTMLElement>('[data-nav-item]')].filter((el) => el.offsetParent !== null)
  if (items.length === 0) return
  const index = items.indexOf(document.activeElement as HTMLElement)
  const next = index === -1 ? (direction === 1 ? 0 : items.length - 1) : Math.min(items.length - 1, Math.max(0, index + direction))
  items[next]?.focus()
  items[next]?.scrollIntoView({ block: 'nearest' })
}

/** Application-wide keyboard shortcuts. Dialogs own Escape and Tab; this ignores most keys while one is open. */
export function useGlobalHotkeys(route: Route): void {
  useEffect(() => {
    let lastKey: { key: string; at: number } | undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      const ui = useUi.getState()
      if (matchShortcut(event, 'mod+k')) {
        event.preventDefault()
        if (ui.paletteOpen) ui.closePalette()
        else ui.openPalette()
        return
      }
      if (modalOpen()) return

      if (matchShortcut(event, 'mod+n')) {
        event.preventDefault()
        ui.setNewFactoryOpen(true)
      } else if (matchShortcut(event, 'mod+,')) {
        event.preventDefault()
        navigate({ page: 'settings' })
      } else if (matchShortcut(event, SIBLING_SHORTCUT)) {
        event.preventDefault()
        void useSibling.getState().press()
      } else if (matchShortcut(event, 'mod+b')) {
        event.preventDefault()
        ui.toggleSidebar()
      } else if (matchShortcut(event, 'mod+enter')) {
        // Text fields handle their own Ctrl+Enter (the task box starts a run, dialogs submit).
        const target = event.target instanceof HTMLElement ? event.target : null
        const mayRun = shortcutMayStartRun({
          typing: isTypingTarget(event.target),
          onControl: !!target?.closest('button, a, [role="button"], [role="switch"]'),
          inApproval: !!target?.closest('[data-approval-panel]'),
          runBusy: !!document.querySelector('[data-run-busy="true"]')
        })
        if (route.page === 'factory' && mayRun) {
          event.preventDefault()
          ui.requestRun(route.id)
        }
      } else {
        const page = PAGE_SHORTCUTS.find((p) => matchShortcut(event, p.key))
        if (page) {
          event.preventDefault()
          navigate(page.route)
          return
        }
        if (isTypingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
        // A list that handled the key itself (the decisions list) has already called preventDefault.
        if (event.defaultPrevented) return
        const step = sequenceStep(lastKey, event.key, Date.now())
        lastKey = step === 'start' ? { key: 'g', at: Date.now() } : undefined
        if (step === 'start') return
        if (step) {
          event.preventDefault()
          navigate(step === 'decisions' ? { page: 'work', tab: 'decisions' } : { page: step } as Route)
          return
        }
        if (event.key === '?') {
          event.preventDefault()
          ui.setShortcutsOpen(true)
        } else if (event.key === '/') {
          const search = document.querySelector<HTMLInputElement>('[data-search-input]')
          if (search) {
            event.preventDefault()
            search.focus()
            search.select()
          }
        } else if (event.key === 'j' || event.key === 'k') {
          moveListFocus(event.key === 'j' ? 1 : -1)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [route])
}
