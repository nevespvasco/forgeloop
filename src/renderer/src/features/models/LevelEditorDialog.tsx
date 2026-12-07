import { useEffect, useState } from 'react'
import { MAX_LEVEL_DESCRIPTION_CHARS, MAX_LEVEL_LABEL_CHARS, type ModelLevel } from '@shared/domain-helpers'
import { Button } from '@/components/Button'
import { Field } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import { levelNameProblem } from './levelHelpers'

interface Props {
  open: boolean
  /** The level being edited; unset makes a new one. */
  level?: ModelLevel | undefined
  /** Names of the other levels, compared case-insensitively. */
  taken: readonly string[]
  onClose(): void
  onSave(label: string, description: string): void
}

/** Name and description of a level (ADR-0060). The id never changes, so steps and presets that use the level keep it. */
export function LevelEditorDialog({ open, level, taken, onClose, onSave }: Props) {
  const [label, setLabel] = useState('')
  const [description, setDescription] = useState('')
  const [touched, setTouched] = useState(false)
  useEffect(() => {
    if (!open) return
    setLabel(level?.label ?? '')
    setDescription(level?.description ?? '')
    setTouched(false)
    // Only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const problem = levelNameProblem(label, taken)
  const submit = (): void => {
    setTouched(true)
    if (problem) return
    onSave(label.trim(), description.trim())
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={level ? 'Edit level' : 'New level'}
      description="A level says how demanding a step is. Each preset (and each provider) chooses the model a level uses."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!!problem && touched} onClick={submit}>{level ? 'Save changes' : 'Create level'}</Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Name" error={touched ? problem : undefined}>
          {(id) => (
            <input
              id={id}
              className="input"
              value={label}
              maxLength={MAX_LEVEL_LABEL_CHARS + 20}
              placeholder="e.g. Deep reasoning"
              onChange={(e) => setLabel(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  submit()
                }
              }}
            />
          )}
        </Field>
        <Field label="What it is for" hint="Shown beside the level wherever you choose its model.">
          {(id) => (
            <input
              id={id}
              className="input"
              value={description}
              maxLength={MAX_LEVEL_DESCRIPTION_CHARS}
              placeholder="e.g. Architecture decisions and tricky bugs"
              onChange={(e) => setDescription(e.target.value)}
            />
          )}
        </Field>
      </div>
    </Modal>
  )
}
