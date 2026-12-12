import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Callout, Dialog, DialogContent, TextField } from '@nevespvasco/dark-ui-kit'
import { errorText } from '../hooks'

export interface ConfirmDialogProps {
  open: boolean
  title: string
  /** What will happen, in a line. */
  description?: ReactNode
  /** Extra detail in the body, under the description. */
  children?: ReactNode
  confirmLabel: string
  /** A destructive action: the confirm button is red and Cancel has the focus. */
  danger?: boolean
  /** When set, the confirm button stays off until this exact text is typed. */
  requireText?: string
  /** Runs when confirmed. A thrown error stays in the dialog; success closes it through `onClose`. */
  onConfirm(): void | Promise<void>
  onClose(): void
}

/**
 * The edition's one confirmation: the kit's dialog in place of `window.confirm`. A failure is shown in the dialog and the
 * dialog stays open so the action can be retried; the buttons are off while it runs.
 */
export function ConfirmDialog({ open, title, description, children, confirmLabel, danger, requireText, onConfirm, onClose }: ConfirmDialogProps) {
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const contentRef = useRef<HTMLDivElement>(null)

  // A dialog that opens again starts clean.
  useEffect(() => {
    if (open) {
      setTyped('')
      setBusy(false)
      setProblem(undefined)
    }
  }, [open])

  const ready = !busy && (requireText === undefined || typed === requireText)
  const confirm = async (): Promise<void> => {
    if (!ready) return
    setBusy(true)
    setProblem(undefined)
    try {
      await onConfirm()
      onClose()
    } catch (error) {
      setProblem(errorText(error))
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onClose() }}>
      <DialogContent
        ref={contentRef}
        size="sm"
        title={title}
        description={description}
        // The field takes the focus when there is one, Cancel on a destructive action, and the kit's default otherwise.
        onOpenAutoFocus={(event) => {
          const target = contentRef.current?.querySelector<HTMLElement>('input, [data-autofocus]')
          if (!target) return
          event.preventDefault()
          target.focus()
        }}
        footer={
          <>
            <Button size="sm" onClick={onClose} disabled={busy} data-autofocus={danger ? '' : undefined}>Cancel</Button>
            <Button size="sm" variant={danger ? 'danger' : 'primary'} disabled={!ready} loading={busy} onClick={() => void confirm()}>{confirmLabel}</Button>
          </>
        }
      >
        <form
          className="ap-dialog"
          onSubmit={(event) => {
            event.preventDefault()
            void confirm()
          }}
        >
          {children}
          {requireText !== undefined ? (
            <TextField
              label={`Type "${requireText}" to confirm`}
              value={typed}
              onValueChange={setTyped}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              disabled={busy}
            />
          ) : null}
          {problem ? <Callout tone="danger">{problem}</Callout> : null}
        </form>
      </DialogContent>
    </Dialog>
  )
}
