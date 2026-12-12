import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { siblingShortName } from '@shared/sibling-helpers'
import { AutopilotMark } from '@/components/AutopilotMark'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { Tooltip } from '@/components/Tooltip'
import { useSibling } from '@/state/sibling'

export const SIBLING_SHORTCUT = 'mod+shift+o'
const SIBLING_COLOR = '#2fd0b0'

/**
 * The switch to the other app, always at the top of the sidebar (ADR-0111): a round button with the other app's mark that
 * widens on hover or focus, spins while the other app starts, and when it is not installed explains that it is a separate
 * download. The window only asks; the main process finds and starts the app.
 */
export function SiblingButton({ collapsed }: { collapsed: boolean }) {
  const app = useSibling((s) => s.app)
  const phase = useSibling((s) => s.phase)
  const press = useSibling((s) => s.press)
  const dismiss = useSibling((s) => s.dismiss)
  const download = useSibling((s) => s.download)
  const anchor = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void useSibling.getState().refresh()
    const onFocus = (): void => void useSibling.getState().refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  if (!app) return null
  const short = siblingShortName(app.name)
  const label = !app.installed ? `Get ${short}` : phase.kind === 'opening' ? 'Opening…' : phase.kind === 'opened' ? 'Opened' : `Open ${short}`
  const aria = app.installed ? `Open ${app.name}` : `${app.name} is not installed`

  const pill = (
    <button
      type="button"
      className="sibling__pill"
      aria-label={aria}
      aria-keyshortcuts="Control+Shift+O"
      aria-busy={phase.kind === 'opening' || undefined}
      aria-haspopup={phase.kind === 'problem' ? 'dialog' : undefined}
      onClick={() => void press()}
    >
      <span className="sibling__label" aria-hidden="true">{label}</span>
      <span className="sibling__swap" aria-hidden="true">
        <Icon name={phase.kind === 'opened' ? 'check' : 'refresh'} size={12} />
      </span>
      <span className="sibling__icon" aria-hidden="true">
        <AutopilotMark size={16} />
      </span>
    </button>
  )

  return (
    <div
      ref={anchor}
      className="sibling"
      data-phase={phase.kind}
      data-installed={app.installed}
      style={{ ['--sibling-color' as string]: SIBLING_COLOR }}
    >
      {collapsed ? <Tooltip label={aria} shortcut={SIBLING_SHORTCUT} side="right">{pill}</Tooltip> : pill}
      <span className="sr-only" role="status">{phase.kind === 'opening' ? `Opening ${app.name}` : phase.kind === 'opened' ? `${app.name} opened` : ''}</span>
      {phase.kind === 'problem' ? (
        <SiblingNotice anchor={anchor} title={phase.missing ? `${short} isn't installed` : `${short} did not open`} message={phase.message} onDismiss={dismiss}>
          {phase.missing ? (
            <Button variant="primary" size="sm" icon="external" onClick={() => void download()}>Download page</Button>
          ) : (
            <Button variant="primary" size="sm" onClick={() => void press()}>Try again</Button>
          )}
        </SiblingNotice>
      ) : null}
    </div>
  )
}

/** A small dialog next to the button. It is drawn on the page, not inside the sidebar, which scrolls and clips what overflows it. */
function SiblingNotice({ anchor, title, message, onDismiss, children }: { anchor: React.RefObject<HTMLDivElement | null>; title: string; message: string; onDismiss(): void; children: React.ReactNode }) {
  const [box, setBox] = useState<{ top: number; left: number } | null>(null)
  const panel = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const rect = anchor.current?.getBoundingClientRect()
    if (rect) setBox({ top: rect.bottom + 8, left: Math.max(8, Math.min(rect.left, window.innerWidth - 264)) })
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
    <div ref={panel} className="sibling-notice" role="dialog" aria-label={title} style={{ top: box.top, left: box.left }}>
      <p className="sibling-notice__title">{title}</p>
      <p className="sibling-notice__text">{message}</p>
      <div className="sibling-notice__actions">
        <Button variant="ghost" size="sm" onClick={onDismiss}>Dismiss</Button>
        {children}
      </div>
    </div>,
    document.body
  )
}
