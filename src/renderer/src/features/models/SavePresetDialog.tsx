import { useEffect, useState } from 'react'
import { MAX_PRESET_NAME_CHARS, MAX_SAVED_PRESETS } from '@shared/domain-helpers'
import { PRESET_LABELS } from '@shared/model-presets'
import { Button } from '@/components/Button'
import { Field } from '@/components/Fields'
import { Modal } from '@/components/Modal'

interface Props {
  open: boolean
  /** Names already taken (built-in and saved), compared case-insensitively. */
  taken: readonly string[]
  /** How many presets are saved already. */
  count: number
  onClose(): void
  onSave(name: string): void
}

/** The name problem, if any: empty, too long, already used by a built-in or saved preset. */
export function presetNameProblem(name: string, taken: readonly string[]): string | undefined {
  const trimmed = name.trim()
  if (trimmed === '') return 'Give the preset a name.'
  if (trimmed.length > MAX_PRESET_NAME_CHARS) return `Use at most ${MAX_PRESET_NAME_CHARS} characters.`
  const lower = trimmed.toLowerCase()
  if (taken.some((t) => t.toLowerCase() === lower) || Object.values(PRESET_LABELS).some((l) => l.toLowerCase() === lower)) return 'A preset with this name already exists.'
  return undefined
}

/** Asks for the name of a preset made from the factory's current step tiers. Nothing is saved until the user confirms. */
export function SavePresetDialog({ open, taken, count, onClose, onSave }: Props) {
  const [name, setName] = useState('')
  const [touched, setTouched] = useState(false)
  useEffect(() => {
    if (open) {
      setName('')
      setTouched(false)
    }
  }, [open])
  const full = count >= MAX_SAVED_PRESETS
  const problem = full ? `You can keep ${MAX_SAVED_PRESETS} presets. Delete one in Settings → Models first.` : presetNameProblem(name, taken)
  const submit = (): void => {
    setTouched(true)
    if (!problem) onSave(name.trim())
  }
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Save as preset"
      description="Keeps the tier of each kind of step in this factory, so you can pick it in another factory."
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!!problem && touched} onClick={submit}>Save preset</Button>
        </>
      }
    >
      <Field label="Name" error={touched || full ? problem : undefined}>
        {(id) => (
          <input
            id={id}
            className="input"
            value={name}
            maxLength={MAX_PRESET_NAME_CHARS + 20}
            placeholder="e.g. Careful reviews"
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
    </Modal>
  )
}
