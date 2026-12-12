import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@nevespvasco/dark-ui-kit'
import { Check, ExternalLink, RefreshCw } from 'lucide-react'
import type { SiblingApp } from '@shared/domain'
import { pressSibling, SIBLING_OPENED_MS, siblingShortName, type SiblingPhase } from '@shared/sibling-helpers'
import { api } from '../api'
import { errorText } from '../hooks'
import { ForgeloopMark } from './ForgeloopMark'

export const SIBLING_COLOR = '#f08a46'
export const IS_MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
export const SIBLING_KEYS = IS_MAC ? '⌘⇧O' : 'Ctrl+Shift+O'

export interface SiblingSwitch {
  app: SiblingApp | null
  phase: SiblingPhase
  press(): void
  dismiss(): void
  download(): void
}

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

/**
 * The switch to Forgeloop, always at the top of the window: a round button with the other app's mark that widens on hover or
 * focus, runs a ring round itself while the other app starts, and when it is not installed explains that it is a separate download.
 */
export function SiblingButton({ switcher }: { switcher: SiblingSwitch }) {
  const { app, phase, press, dismiss, download } = switcher
  const anchor = useRef<HTMLDivElement>(null)
  if (!app) return null
  const short = siblingShortName(app.name)
  const label = !app.installed ? `Get ${short}` : phase.kind === 'opening' ? 'Opening…' : phase.kind === 'opened' ? 'Opened' : `Open ${short}`
  const aria = app.installed ? `Open ${app.name}` : `${app.name} is not installed`

  return (
    <div ref={anchor} className="ap-sibling" data-phase={phase.kind} data-installed={app.installed} style={{ ['--sibling-color' as string]: SIBLING_COLOR }}>
      <button
        type="button"
        className="ap-sibling__pill"
        aria-label={aria}
        title={`${aria} (${SIBLING_KEYS})`}
        aria-keyshortcuts="Control+Shift+O"
        aria-busy={phase.kind === 'opening' || undefined}
        aria-haspopup={phase.kind === 'problem' ? 'dialog' : undefined}
        onClick={press}
      >
        <span className="ap-sibling__label" aria-hidden="true">{label}</span>
        <span className="ap-sibling__swap" aria-hidden="true">{phase.kind === 'opened' ? <Check className="size-3" /> : <RefreshCw className="size-3" />}</span>
        <span className="ap-sibling__icon" aria-hidden="true"><ForgeloopMark size={16} /></span>
      </button>
      <span className="sr-only" role="status">{phase.kind === 'opening' ? `Opening ${app.name}` : phase.kind === 'opened' ? `${app.name} opened` : ''}</span>
      {phase.kind === 'problem' ? (
        <SiblingNotice anchor={anchor} title={phase.missing ? `${short} isn't installed` : `${short} did not open`} message={phase.message} onDismiss={dismiss}>
          {phase.missing ? (
            <Button variant="primary" size="sm" onClick={download}><ExternalLink className="size-3.5" aria-hidden="true" /> Download page</Button>
          ) : (
            <Button variant="primary" size="sm" onClick={press}>Try again</Button>
          )}
        </SiblingNotice>
      ) : null}
    </div>
  )
}

/** A small dialog next to the button, drawn on the page so the sidebar's overflow never clips it. */
function SiblingNotice({ anchor, title, message, onDismiss, children }: { anchor: React.RefObject<HTMLDivElement | null>; title: string; message: string; onDismiss(): void; children: React.ReactNode }) {
  const [box, setBox] = useState<{ top: number; left: number } | null>(null)
  const panel = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const rect = anchor.current?.getBoundingClientRect()
    if (rect) setBox({ top: rect.bottom + 8, left: Math.max(8, Math.min(rect.right - 264, window.innerWidth - 272)) })
  }, [anchor])

  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('button')?.focus()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onDismiss()
    }
    const onDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (!panel.current?.contains(target) && !anchor.current?.contains(target)) onDismiss()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
    }
  }, [anchor, onDismiss])

  if (!box) return null
  return createPortal(
    <div ref={panel} className="ap-sibling-notice" role="dialog" aria-label={title} style={{ top: box.top, left: box.left }}>
      <p className="ap-sibling-notice__title">{title}</p>
      <p className="ap-sibling-notice__text">{message}</p>
      <div className="ap-sibling-notice__actions">
        <Button variant="ghost" size="sm" onClick={onDismiss}>Dismiss</Button>
        {children}
      </div>
    </div>,
    document.body
  )
}
