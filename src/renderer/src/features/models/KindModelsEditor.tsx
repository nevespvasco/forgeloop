import type { KindModels, ModelChoice, ModelStepKind } from '@shared/domain'
import { MODEL_STEP_KINDS } from '@shared/domain-helpers'
import { cleanKindModels, recommendedKindModels, RECOMMENDED_TIERS, TIER_LABELS } from '@shared/model-strategy'
import { Button } from '@/components/Button'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { describePreset, mergePreset } from '@/lib/modelStrategy'
import { KIND_META } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import './models.css'

interface Props {
  value: KindModels | undefined
  onChange(next: KindModels | undefined): void
  /** What an unset row falls back to, e.g. "Default" or "Settings / default". */
  inheritLabel: string
  /** Heading id the rows are labelled by. */
  labelledBy: string
}

/** One provider + model row per model step kind, with the recommended preset (applied only after confirmation). */
export function KindModelsEditor({ value, onChange, inheritLabel, labelledBy }: Props) {
  const providers = useCatalog((s) => s.providers.data)
  const defaultProviderId = useCatalog((s) => s.settings.data?.defaultProviderId)
  const mapped = MODEL_STEP_KINDS.filter((k) => value?.[k]?.providerId || value?.[k]?.model).length

  const setRow = (kind: ModelStepKind, choice: ModelChoice): void => onChange(cleanKindModels({ ...(value ?? {}), [kind]: choice }))

  const applyRecommended = async (): Promise<void> => {
    const preset = recommendedKindModels(providers, defaultProviderId)
    if (preset.providers.length === 0) {
      toast.error('No provider for the recommended strategy', preset.message)
      return
    }
    const ok = await confirm({ title: 'Apply the recommended model strategy?', message: describePreset(preset, providers), confirmLabel: 'Apply' })
    if (ok) onChange(cleanKindModels(mergePreset(value, preset)))
  }

  const clearAll = async (): Promise<void> => {
    const ok = await confirm({ title: 'Clear every kind mapping?', message: 'Every step kind goes back to the default provider and model.', confirmLabel: 'Clear', danger: true })
    if (ok) onChange(undefined)
  }

  return (
    <div className="kind-models">
      <div className="kind-models__actions">
        <Button size="sm" icon="sparkles" onClick={() => void applyRecommended()}>Apply recommended…</Button>
        <Button size="sm" variant="ghost" disabled={mapped === 0} onClick={() => void clearAll()}>Clear all</Button>
        <span className="faint" role="status">{mapped === 0 ? 'No kind is mapped yet.' : `${mapped} of ${MODEL_STEP_KINDS.length} kinds mapped.`}</span>
      </div>
      <ul className="kind-models__rows" aria-labelledby={labelledBy}>
        {MODEL_STEP_KINDS.map((kind) => {
          const tier = RECOMMENDED_TIERS[kind]
          return (
            <li key={kind} className="kind-models__row">
              <div className="kind-models__kind">
                <span className="kind-models__name">{KIND_META[kind].label}</span>
                <span className="faint kind-models__tier">{tier ? `Recommended: ${TIER_LABELS[tier]}` : 'No recommendation'}</span>
              </div>
              <ProviderModelPicker
                compact
                hideLabels
                labelPrefix={KIND_META[kind].label}
                inheritLabel={inheritLabel}
                value={value?.[kind] ?? {}}
                onChange={(choice) => setRow(kind, choice)}
              />
            </li>
          )
        })}
      </ul>
    </div>
  )
}
