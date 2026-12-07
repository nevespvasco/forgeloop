import { useEffect, useId, useState } from 'react'
import { BUILT_IN_PRESETS, MAX_PRESET_NAME_CHARS, MAX_SAVED_PRESETS, MODEL_STEP_KINDS, MODEL_TIERS, newId, type BuiltInPreset, type ModelTier } from '@shared/domain-helpers'
import type { SavedPreset, TierModels } from '@shared/domain'
import { PRESET_LABELS, PRESET_TIERS, type KindTiers } from '@shared/model-presets'
import { Button } from '@/components/Button'
import { Field, Select } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import { tierOptionLabel } from '@/lib/modelStrategy'
import { KIND_META } from '@/lib/steps'
import { presetNameProblem } from './presetName'
import { TierModelsEditor } from './TierModelsEditor'
import './models.css'

/** What the editor starts from. `id` is set when an existing saved preset is edited in place. */
export interface PresetDraft {
  id?: string
  name: string
  kindTiers: KindTiers
  tierModels?: TierModels | undefined
  providerId?: string | undefined
  createdAt?: number
}

interface Props {
  open: boolean
  /** `new` and `customize` make a preset; `edit` changes the one in `initial.id`. */
  mode: 'new' | 'edit' | 'customize'
  initial?: PresetDraft | undefined
  /** Names of the other saved presets, compared case-insensitively. */
  taken: readonly string[]
  /** How many presets are saved already. */
  count: number
  onClose(): void
  onSave(preset: SavedPreset): void
}

const TITLES = { new: 'New preset', edit: 'Edit preset', customize: 'Customize as a new preset' } as const
const SUBMIT = { new: 'Create preset', edit: 'Save changes', customize: 'Save as new preset' } as const

/**
 * One editor for a preset (ADR-0053): the tier of each kind of step, and which provider and model each tier means. Used by
 * Settings → Models (new, edit) and by a factory's "Customize…", which saves a new preset and switches the factory to it.
 */
export function PresetEditorDialog({ open, mode, initial, taken, count, onClose, onSave }: Props) {
  const headingId = useId()
  const [name, setName] = useState('')
  const [touched, setTouched] = useState(false)
  const [start, setStart] = useState<BuiltInPreset | ''>('')
  const [tiers, setTiers] = useState<KindTiers>({ ...PRESET_TIERS.balanced })
  const [models, setModels] = useState<TierModels | undefined>(undefined)
  useEffect(() => {
    if (!open) return
    setName(initial?.name ?? '')
    setTouched(false)
    setStart(initial ? '' : 'balanced')
    setTiers({ ...(initial?.kindTiers ?? PRESET_TIERS.balanced) })
    setModels(initial?.tierModels)
    // Only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const full = mode !== 'edit' && count >= MAX_SAVED_PRESETS
  const problem = full ? `You can keep ${MAX_SAVED_PRESETS} presets. Delete one first.` : presetNameProblem(name, taken)
  const submit = (): void => {
    setTouched(true)
    if (problem) return
    const editing = mode === 'edit' && initial?.id
    onSave({
      id: editing ? initial.id! : newId('preset'),
      name: name.trim(),
      kindTiers: { ...tiers },
      ...(models && Object.keys(models).length > 0 ? { tierModels: models } : {}),
      ...(editing && initial?.providerId ? { providerId: initial.providerId } : {}),
      createdAt: editing && initial?.createdAt ? initial.createdAt : Date.now()
    })
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={TITLES[mode]}
      description="How demanding each kind of step is, and which model each level uses. Factories that use the preset follow it."
      size="lg"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!!problem && touched} onClick={submit}>{SUBMIT[mode]}</Button>
        </>
      }
    >
      <div className="stack">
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
        <Field label="Start from" hint="Fills the tier of every kind of step below; change any of them afterwards.">
          {(id) => (
            <Select
              id={id}
              value={start}
              onChange={(e) => {
                const next = e.target.value as BuiltInPreset | ''
                setStart(next)
                if (next) setTiers({ ...PRESET_TIERS[next] })
              }}
            >
              {start === '' ? <option value="">Current tiers</option> : null}
              {BUILT_IN_PRESETS.map((preset) => (
                <option key={preset} value={preset}>{PRESET_LABELS[preset]}</option>
              ))}
            </Select>
          )}
        </Field>
        <ul className="kind-models__rows" aria-label="Tier for each kind of step">
          {MODEL_STEP_KINDS.map((kind) => (
            <li key={kind} className="kind-models__row">
              <label htmlFor={`preset-tier-${kind}`} className="kind-models__name">{KIND_META[kind].label}</label>
              <Select
                id={`preset-tier-${kind}`}
                value={tiers[kind]}
                onChange={(e) => {
                  setStart('')
                  setTiers((t) => ({ ...t, [kind]: e.target.value as ModelTier }))
                }}
              >
                {MODEL_TIERS.map((tier) => (
                  <option key={tier} value={tier}>{tierOptionLabel(tier)}</option>
                ))}
              </Select>
            </li>
          ))}
        </ul>
        <h3 id={headingId} className="factory-settings__title">Model for each level</h3>
        <p className="faint">Leave a level on the default and it uses the provider’s model for it (Settings → Models).</p>
        <TierModelsEditor labelledBy={headingId} inheritLabel="Provider’s default for the level" value={models} onChange={setModels} />
      </div>
    </Modal>
  )
}

