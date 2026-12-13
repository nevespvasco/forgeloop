import { useCallback, useEffect, useRef, useState } from 'react'
import type { SiblingApp } from '@shared/domain'
import { pressSibling, SIBLING_OPENED_MS, type SiblingPhase } from '@shared/sibling-helpers'
import { ForgeloopMark } from '@shared/ui/BrandMarks'
import { SiblingSwitchView, type SiblingSwitch } from '@shared/ui/SiblingSwitch'
import { api } from '../api'
import { errorText } from '../hooks'

const FORGELOOP_ORANGE = '#f08a46'
export const IS_MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
export const SIBLING_KEYS = IS_MAC ? '⌘⇧O' : 'Ctrl+Shift+O'

/**
 * State of the switch to the other app (ADR-0111). One per window: the button and the keyboard shortcut share it. The window
 * only asks; the main process finds and starts the app. It asks again whenever the window gets focus, so installing the other
 * app lights the button up without a restart.
 */
export function useSiblingSwitch(): SiblingSwitch {
  const [app, setApp] = useState<SiblingApp | null>(null)
  const [phase, setPhase] = useState<SiblingPhase>({ kind: 'idle' })
  const busy = useRef(false)
  const current = useRef<SiblingApp | null>(null)
  current.current = app

  const refresh = useCallback(async () => {
    try {
      const next = await api.app.sibling()
      setApp((now) => (now && now.installed === next.installed && now.name === next.name ? now : next))
    } catch {
      // The button only shows what it knows; a failed lookup leaves it as it was.
    }
  }, [])

  useEffect(() => {
    void refresh()
    const on = (): void => void refresh()
    window.addEventListener('focus', on)
    return () => window.removeEventListener('focus', on)
  }, [refresh])

  const press = useCallback(() => {
    const target = current.current
    if (!target || busy.current) return
    busy.current = true
    setPhase({ kind: 'opening' })
    void pressSibling(api.app, target).then((next) => {
      busy.current = false
      setPhase(next)
      if (next.kind === 'opened') window.setTimeout(() => setPhase((p) => (p.kind === 'opened' ? { kind: 'idle' } : p)), SIBLING_OPENED_MS)
    })
  }, [])

  return {
    app,
    phase,
    press,
    dismiss: useCallback(() => setPhase({ kind: 'idle' }), []),
    download: useCallback(() => {
      void api.app.openSiblingDownload().then(
        () => setPhase({ kind: 'idle' }),
        (error: unknown) => setPhase({ kind: 'problem', missing: false, message: errorText(error) })
      )
    }, [])
  }
}

/** Ctrl/⌘+Shift+O opens the other app from anywhere in the window. */
export function useSiblingHotkey(press: () => void): void {
  useEffect(() => {
    const on = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== 'o' || !event.shiftKey || event.altKey) return
      if (!(IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return
      event.preventDefault()
      press()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [press])
}

/** The switch to Forgeloop, always at the top of the window (ADR-0111). What it looks like is `shared/ui/SiblingSwitch.tsx`. */
export function SiblingButton({ switcher }: { switcher: SiblingSwitch }) {
  return <SiblingSwitchView switcher={switcher} mark={<ForgeloopMark size={16} />} color={FORGELOOP_ORANGE} shortcut={SIBLING_KEYS} noticeAlign="right" buttonClass="btn btn--sm" />
}
