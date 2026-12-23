import { useEffect, useState } from 'react'
import { MAX_LEVEL_DESCRIPTION_CHARS, MAX_LEVEL_LABEL_CHARS, type ModelLevel } from '@shared/domain-helpers'
import { Button } from '@/components/Button'
import { Field, TextInput } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import { confirm } from '@/state/confirm'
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

  const changed = open && (label !== (level?.label ?? '') || description !== (level?.description ?? ''))
  // Closing with Escape or a click outside would otherwise lose what was typed without a word.
  const close = async (): Promise<void> => {
    if (changed && !(await confirm({ title: 'Discard your changes?', message: 'This level has edits that are not saved.', confirmLabel: 'Discard', danger: true }))) return
    onClose()
  }

  const problem = levelNameProblem(label, taken)
  const submit = (): void => {
    setTouched(true)
    if (problem) return
    onSave(label.trim(), description.trim())
  }

  return (
    <Modal
      open={open}
      onClose={() => void close()}
      title={level ? 'Edit level' : 'New level'}
      description="How demanding a step is. Presets and providers choose its model."
      footer={
        <>
          <Button onClick={() => void close()}>Cancel</Button>
          <Button variant="primary" disabled={!!problem && touched} onClick={submit}>{level ? 'Save changes' : 'Create level'}</Button>
        </>
      }
    >
      <div className="stack">
        <Field label="Name" error={touched ? problem : undefined}>
          {(id) => (
            <TextInput
              id={id}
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
            <TextInput
              id={id}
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
