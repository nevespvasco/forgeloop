import { useEffect, useMemo, useRef, useState } from 'react'
import { isFactoryNameTaken } from '@shared/domain-helpers'
import { Button } from '@/components/Button'
import { Field } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import { useCatalog } from '@/state/catalog'
import { useIdentityState } from '@/state/identity'

/** Name and description of a factory: asked when it is created and when it is renamed. The name is required and unique in its project (ADR-0047). */
export function IdentityDialog() {
  const request = useIdentityState((s) => s.request)
  const close = useIdentityState((s) => s.close)
  const factories = useCatalog((s) => s.factories.data)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const nameRef = useRef<HTMLInputElement>(null)
  const renaming = request?.options.mode === 'rename'

  useEffect(() => {
    if (!request) return
    setName(request.defaults.name)
    setDescription(request.defaults.description)
  }, [request])

  const taken = useMemo(
    () => !!request && name.trim() !== '' && isFactoryNameTaken(name, factories, request.options.projectId, request.options.excludeId),
    [request, name, factories]
  )
  const canSubmit = name.trim() !== '' && !taken

  const submit = (): void => {
    if (!canSubmit) return
    close({ name: name.trim(), description: description.trim() })
  }

  return (
    <Modal
      open={request !== null}
      onClose={() => close(null)}
      title={renaming ? 'Rename factory' : 'Name your factory'}
      size="sm"
      initialFocus={nameRef}
      footer={
        <>
          <Button onClick={() => close(null)}>Cancel</Button>
          <Button variant="primary" disabled={!canSubmit} onClick={submit}>{renaming ? 'Save' : 'Create'}</Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Name" error={taken ? 'A factory with this name already exists in this project.' : undefined}>
          {(id) => (
            <input
              id={id}
              ref={nameRef}
              className="input"
              value={name}
              maxLength={80}
              placeholder="e.g. Ship a fix"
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
        <Field label="Description">
          {(id) => (
            <textarea id={id} className="input" rows={2} value={description} placeholder="Optional" onChange={(e) => setDescription(e.target.value)} />
          )}
        </Field>
      </div>
    </Modal>
  )
}
