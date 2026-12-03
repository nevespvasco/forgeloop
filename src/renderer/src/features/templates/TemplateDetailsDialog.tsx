import { useEffect, useRef, useState } from 'react'
import type { CustomTemplatePatch, TemplateCategory } from '@shared/domain'
import { Button } from '@/components/Button'
import { Field, Select } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import { errorMessage } from '@/lib/errors'
import { CATEGORY_LABEL, CATEGORY_ORDER } from './categories'

interface Props {
  open: boolean
  title: string
  description: string
  confirmLabel: string
  initial: { name: string; description: string; category: TemplateCategory }
  /** Resolves when saved; a rejection is shown in the dialog and keeps it open. */
  onSubmit(details: Required<CustomTemplatePatch>): Promise<void>
  onClose(): void
}

/** Name, description and category of a template of your own: used when saving one and when editing it. */
export function TemplateDetailsDialog({ open, title, description, confirmLabel, initial, onSubmit, onClose }: Props) {
  const [name, setName] = useState(initial.name)
  const [text, setText] = useState(initial.description)
  const [category, setCategory] = useState(initial.category)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setName(initial.name)
    setText(initial.description)
    setCategory(initial.category)
    setError(undefined)
    // Reset only when the dialog opens for a (possibly different) subject.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial.name, initial.description, initial.category])

  const submit = async (): Promise<void> => {
    if (!name.trim()) return
    setBusy(true)
    setError(undefined)
    try {
      await onSubmit({ name: name.trim(), description: text.trim(), category })
      onClose()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      initialFocus={nameRef}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => void submit()}>{confirmLabel}</Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Name" error={error}>
          {(id) => (
            <input
              id={id}
              ref={nameRef}
              className="input"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submit()
              }}
            />
          )}
        </Field>
        <Field label="Description" hint="Shown on the template card.">
          {(id) => <textarea id={id} className="input" rows={3} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />}
        </Field>
        <Field label="Group">
          {(id) => (
            <Select id={id} value={category} onChange={(e) => setCategory(e.target.value as TemplateCategory)}>
              {CATEGORY_ORDER.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
            </Select>
          )}
        </Field>
      </div>
    </Modal>
  )
}
