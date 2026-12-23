import { useRef, useState } from 'react'
import { Button } from '@/components/Button'
import { Field, TextArea } from '@/components/Fields'
import { Modal } from '@/components/Modal'

interface Props {
  /** Called once the person confirmed. `reason` is what they wrote, only with `askReason`. */
  onStop(reason?: string): unknown
  /** Offer a box for the reason, kept in the history. */
  askReason?: boolean
  /** Text already typed elsewhere in the panel, to start the reason with. */
  reason?: string
  loading?: boolean
  disabled?: boolean
  size?: 'sm' | 'md'
}

/** *Stop run* with its question: the same words and the same consequences wherever a run can be stopped. */
export function StopRunButton({ onStop, askReason, reason: typed = '', loading, disabled, size }: Props) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const keep = useRef<HTMLButtonElement>(null)
  const show = (): void => {
    setReason(typed)
    setOpen(true)
  }
  const stop = (): void => {
    setOpen(false)
    onStop(askReason && reason.trim() ? reason.trim() : undefined)
  }
  return (
    <>
      <Button variant="danger" icon="stop" size={size} loading={loading} disabled={disabled} onClick={show}>
        Stop run
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Stop this run?"
        description="The step it is on loses its work. Finished steps are kept, and you can continue the run later."
        size="sm"
        initialFocus={keep}
        footer={
          <>
            <Button variant="danger" onClick={stop}>Stop run</Button>
            <span className="spacer" />
            <Button ref={keep} onClick={() => setOpen(false)}>Keep it</Button>
          </>
        }
      >
        {askReason ? (
          <Field label="Reason (optional)" hint="Kept in the run's history.">
            {(id) => <TextArea id={id} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        ) : null}
      </Modal>
    </>
  )
}
