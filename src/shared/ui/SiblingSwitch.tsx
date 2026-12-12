/**
 * The switch to the other app, drawn once for both renderers (ADR-0111). Each window keeps its own state (the assisted app a store,
 * Autopilot a hook) and passes it in; what the button looks like and how its notice behaves live here. The styles are
 * `renderer/src/styles/sibling.css`, which both windows import.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@nevespvasco/dark-ui-kit'
import { Check, ExternalLink, RefreshCw } from 'lucide-react'
import type { SiblingApp } from '../domain'
import { siblingLabels, siblingNoticeBox, watchNoticeDismiss, type SiblingPhase } from '../sibling-helpers'

export interface SiblingSwitch {
  app: SiblingApp | null
  phase: SiblingPhase
  press(): void
  dismiss(): void
  download(): void
}

interface SiblingSwitchProps {
  switcher: SiblingSwitch
  /** The other app's mark. */
  mark: ReactNode
  /** The other app's colour: the ring, the outline and the pulse. */
  color: string
  /** Shown as the button's title, e.g. `Ctrl+Shift+O`. */
  shortcut: string
  /** Which edge of the button the notice lines up with. */
  noticeAlign: 'left' | 'right'
  /** The class the window gives its small buttons, so the notice's buttons look like its other ones. */
  buttonClass?: string
  /** Lets a window put its own tooltip around the button (the assisted app does when its sidebar is a rail). */
  wrapPill?: (pill: ReactNode, label: string) => ReactNode
}

export function SiblingSwitchView({ switcher, mark, color, shortcut, noticeAlign, buttonClass, wrapPill }: SiblingSwitchProps) {
  const { app, phase, press, dismiss, download } = switcher
  const anchor = useRef<HTMLDivElement>(null)
  if (!app) return null
  const { short, label, aria, announce } = siblingLabels(app, phase)

  const pill = (
    <button
      type="button"
      className="sibling__pill"
      aria-label={aria}
      title={wrapPill ? undefined : `${aria} (${shortcut})`}
      aria-keyshortcuts="Control+Shift+O"
      aria-busy={phase.kind === 'opening' || undefined}
      aria-haspopup={phase.kind === 'problem' ? 'dialog' : undefined}
      onClick={press}
    >
      <span className="sibling__label" aria-hidden="true">{label}</span>
      <span className="sibling__swap" aria-hidden="true">{phase.kind === 'opened' ? <Check size={12} /> : <RefreshCw size={12} />}</span>
      <span className="sibling__icon" aria-hidden="true">{mark}</span>
    </button>
  )

  return (
    <div ref={anchor} className="sibling" data-phase={phase.kind} data-installed={app.installed} style={{ '--sibling-color': color } as CSSProperties}>
      {wrapPill ? wrapPill(pill, aria) : pill}
      <span className="sr-only" role="status">{announce}</span>
      {phase.kind === 'problem' ? (
        <SiblingNotice anchor={anchor} align={noticeAlign} buttonClass={buttonClass} title={phase.missing ? `${short} isn't installed` : `${short} did not open`} message={phase.message} onDismiss={dismiss}>
          {phase.missing ? (
            <Button variant="primary" size="sm" className={buttonClass} leadingIcon={<ExternalLink size={14} />} onClick={download}>Download page</Button>
          ) : (
            <Button variant="primary" size="sm" className={buttonClass} onClick={press}>Try again</Button>
          )}
        </SiblingNotice>
      ) : null}
    </div>
  )
}

/** The notice, drawn on the page and not inside the sidebar, which scrolls and clips what overflows it. */
function SiblingNotice({ anchor, align, buttonClass, title, message, onDismiss, children }: { anchor: RefObject<HTMLDivElement | null>; align: 'left' | 'right'; buttonClass: string | undefined; title: string; message: string; onDismiss(): void; children: ReactNode }) {
  const [box, setBox] = useState<{ top: number; left: number } | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const rect = anchor.current?.getBoundingClientRect()
    if (rect) setBox(siblingNoticeBox(rect, window.innerWidth, align))
  }, [anchor, align])
  useEffect(() => watchNoticeDismiss(() => panel.current, () => anchor.current, onDismiss), [anchor, onDismiss])
  if (!box) return null
  return createPortal(
    <div ref={panel} className="sibling-notice" role="dialog" aria-label={title} style={box}>
      <p className="sibling-notice__title">{title}</p>
      <p className="sibling-notice__text">{message}</p>
      <div className="sibling-notice__actions">
        <Button variant="ghost" size="sm" className={buttonClass} onClick={onDismiss}>Dismiss</Button>
        {children}
      </div>
    </div>,
    document.body
  )
}
