import { useId } from 'react'
import { useConfirmState } from '@/state/confirm'
import { Button } from './Button'
import { Modal } from './Modal'

/** Renders the dialog behind `confirm()`. Mount once. */
export function ConfirmHost() {
  const request = useConfirmState((s) => s.request)
  const close = useConfirmState((s) => s.close)
  const messageId = useId()
  return (
    <Modal
      open={request !== null}
      onClose={() => close(false)}
      title={request?.title ?? ''}
      size="sm"
      describedBy={messageId}
      footer={
        <>
          <Button onClick={() => close(false)} data-autofocus={request?.danger ? '' : undefined}>Cancel</Button>
          <Button variant={request?.danger ? 'danger' : 'primary'} onClick={() => close(true)} data-autofocus={request?.danger ? undefined : ''}>
            {request?.confirmLabel ?? 'Confirm'}
          </Button>
        </>
      }
    >
      <p id={messageId} className="confirm-message">{request?.message}</p>
    </Modal>
  )
}
