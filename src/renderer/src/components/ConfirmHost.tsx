import { useId } from 'react'
import { useConfirmState } from '@/state/confirm'
import { Button } from './Button'
import { Modal } from './Modal'
import { Checkbox } from './Checkbox'

/** Renders the dialog behind `confirm()`. Mount once. */
export function ConfirmHost() {
  const request = useConfirmState((s) => s.request)
  const close = useConfirmState((s) => s.close)
  const checked = useConfirmState((s) => s.checked)
  const setChecked = useConfirmState((s) => s.setChecked)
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
          {request?.alternateLabel ? <Button onClick={() => close(false, true)}>{request.alternateLabel}</Button> : null}
          <Button variant={request?.danger ? 'danger' : 'primary'} onClick={() => close(true)} data-autofocus={request?.danger ? undefined : ''}>
            {request?.confirmLabel ?? 'Confirm'}
          </Button>
        </>
      }
    >
      <p id={messageId} className="confirm-message">{request?.message}</p>
      {request?.checkbox ? (
        <label className="confirm-choice">
          <Checkbox checked={checked} onChange={(on) => setChecked(on)} />
          <span>{request.checkbox.label}</span>
        </label>
      ) : null}
    </Modal>
  )
}
