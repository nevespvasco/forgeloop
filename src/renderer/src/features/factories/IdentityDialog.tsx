import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/Button'
import { Field } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import { useIdentityState } from '@/state/identity'

/** Name and description of a factory being created: asked here and nowhere else (ADR-0046). */
export function IdentityDialog() {
  const request = useIdentityState((s) => s.request)
  const close = useIdentityState((s) => s.close)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!request) return
    setName(request.defaults.name)
    setDescription(request.defaults.description)
  }, [request])

  const submit = (): void => {
    if (name.trim() === '') return
    close({ name: name.trim(), description: description.trim() })
  }

  return (
    <Modal
      open={request !== null}
      onClose={() => close(null)}
      title="Name your factory"
      description="You choose these now; they are not edited later."
      size="sm"
      initialFocus={nameRef}
      footer={
        <>
          <Button onClick={() => close(null)}>Cancel</Button>
          <Button variant="primary" disabled={name.trim() === ''} onClick={submit}>Create</Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Name">
          {(id) => (
            <input
              id={id}
              ref={nameRef}
              className="input"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  submit()
                }
              }}
            />
          )}
        </Field>
        <Field label="Description" hint="Optional.">
          {(id) => (
            <textarea id={id} className="input" rows={3} value={description} placeholder="What is this factory for?" onChange={(e) => setDescription(e.target.value)} />
          )}
        </Field>
      </div>
    </Modal>
  )
}
