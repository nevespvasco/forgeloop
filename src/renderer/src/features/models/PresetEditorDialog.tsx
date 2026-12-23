import { useEffect, useId, useState } from 'react'
import { BUILT_IN_PRESETS, MAX_PRESET_NAME_CHARS, MAX_SAVED_PRESETS, MODEL_STEP_KINDS, newId, type BuiltInPreset, type ModelTier } from '@shared/domain-helpers'
import type { SavedPreset, TierModels } from '@shared/domain'
import { PRESET_LABELS, PRESET_TIERS, type KindTiers } from '@shared/model-presets'
import { Button } from '@/components/Button'
import { Field, Select, TextInput } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import { useLevels } from '@/lib/useLevels'
import { unavailableTierRows } from '@shared/provider-usage'
import { levelLabel } from '@shared/domain-helpers'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { KIND_META } from '@/lib/steps'
import { presetNameProblem } from './presetName'
import { describePresetTiers } from './presetSummary'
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
  /** `new` and `customize` make a preset; `edit` changes the one in `initial.id`; `builtin` changes only the models of a built-in preset (its levels are fixed). */
  mode: 'new' | 'edit' | 'customize' | 'builtin'
  /** For `builtin`: which preset, and what to do with its models (undefined = back to the provider's default). */
  builtIn?: BuiltInPreset
  onSaveModels?(models: TierModels | undefined): void
  initial?: PresetDraft | undefined
  /** Names of the other saved presets, compared case-insensitively. */
  taken: readonly string[]
  /** How many presets are saved already. */
  count: number
  onClose(): void
  onSave(preset: SavedPreset): void
}

const TITLES = { new: 'New preset', edit: 'Edit preset', customize: 'Customize as a new preset', builtin: 'Models of the preset' } as const
const SUBMIT = { new: 'Create preset', edit: 'Save changes', customize: 'Save as new preset', builtin: 'Save models' } as const

/**
 * One editor for a preset (ADR-0059): the level of each kind of step, and which provider and model each level means. Used by
 * Settings → Models (new, edit) and by a factory's "Customize…", which saves a new preset and switches the factory to it.
 */
export function PresetEditorDialog({ open, mode, builtIn, initial, taken, count, onClose, onSave, onSaveModels }: Props) {
  const headingId = useId()
  const levels = useLevels()
  const builtin = mode === 'builtin'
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

  const startTiers = initial?.kindTiers ?? PRESET_TIERS.balanced
  const changed = open && (name !== (initial?.name ?? '') || JSON.stringify(models ?? {}) !== JSON.stringify(initial?.tierModels ?? {}) || MODEL_STEP_KINDS.some((kind) => tiers[kind] !== startTiers[kind]))
  // Closing with Escape or a click outside would otherwise lose what was typed without a word.
  const close = async (): Promise<void> => {
    if (changed && !(await confirm({ title: 'Discard your changes?', message: 'This preset has edits that are not saved.', confirmLabel: 'Discard', danger: true }))) return
    onClose()
  }

  const full = mode !== 'edit' && !builtin && count >= MAX_SAVED_PRESETS
  const providers = useCatalog((s) => s.providers.data)
  // A level on a deleted or switched-off provider: the preset is not saved until another provider is chosen for it.
  const gone = unavailableTierRows(models, providers, levels)
  const goneProblem = gone.length > 0
    ? `Choose another provider for ${gone.map((r) => `“${levelLabel(r.tier, levels)}”`).join(', ')}: ${gone.length === 1 ? 'its provider is' : 'their providers are'} deleted or switched off.`
    : undefined
  const problem = builtin ? undefined : full ? `You can keep ${MAX_SAVED_PRESETS} presets. Delete one first.` : presetNameProblem(name, taken)
  const submit = (): void => {
    setTouched(true)
    if (problem || goneProblem) return
    if (builtin) {
      onSaveModels?.(models && Object.keys(models).length > 0 ? models : undefined)
      return
    }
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
      onClose={() => void close()}
      title={builtIn ? `Models of the ${PRESET_LABELS[builtIn]} preset` : TITLES[mode]}
      description={builtin ? `Which provider and model each level of ${builtIn ? PRESET_LABELS[builtIn] : 'this preset'} uses. Factories on it follow.` : 'How demanding each kind of step is, and which model each level uses.'}
      size="lg"
      footer={
        <>
          <Button onClick={() => void close()}>Cancel</Button>
          <Button variant="primary" disabled={(!!problem && touched) || !!goneProblem} onClick={submit}>{SUBMIT[mode]}</Button>
        </>
      }
    >
      <div className="stack">
        {builtin ? (
          <p className="muted">{describePresetTiers(builtIn ?? 'balanced', undefined)}</p>
        ) : (
          <>
            <Field label="Name" error={touched || full ? problem : undefined}>
              {(id) => (
                <TextInput
                  id={id}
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
            <Field label="Start from" hint="Fills the level of every kind of step below.">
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
                  {start === '' ? <option value="">Current levels</option> : null}
                  {BUILT_IN_PRESETS.map((preset) => (
                    <option key={preset} value={preset}>{PRESET_LABELS[preset]}</option>
                  ))}
                </Select>
              )}
            </Field>
            <ul className="kind-models__rows" aria-label="Level for each kind of step">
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
                    {levels.map((level) => (
                      <option key={level.id} value={level.id}>{level.label}</option>
                    ))}
                  </Select>
                </li>
              ))}
            </ul>
          </>
        )}
        <h3 id={headingId} className="factory-settings__title">Model for each level</h3>
        <p className="faint">Each level can use a different provider. A level you leave open uses the factory’s provider, or the default one.</p>
        <TierModelsEditor labelledBy={headingId} inheritLabel="Factory’s or default provider" value={models} onChange={setModels} />
        {goneProblem ? <p className="field__error" role="alert">{goneProblem}</p> : null}
      </div>
    </Modal>
  )
}

