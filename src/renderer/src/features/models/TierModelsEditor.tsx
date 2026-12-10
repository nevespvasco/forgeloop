import type { ModelChoice, TierModels } from '@shared/domain'
import type { ModelTier } from '@shared/domain-helpers'
import { cleanTierModels, recommendedTierModels } from '@shared/model-strategy'
import { Button } from '@/components/Button'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { describeTierPreset } from '@/lib/modelStrategy'
import { useLevels } from '@/lib/useLevels'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import './models.css'

interface Props {
  value: TierModels | undefined
  onChange(next: TierModels | undefined): void
  /** What an unset row falls back to, e.g. "Provider’s model for the tier". */
  inheritLabel: string
  /** Heading id the rows are labelled by. */
  labelledBy: string
}

/** One provider + model row per level (ADR-0037, ADR-0060): each level can use a different provider. The recommended mapping is applied only after confirmation. */
export function TierModelsEditor({ value, onChange, inheritLabel, labelledBy }: Props) {
  const providers = useCatalog((s) => s.providers.data)
  const defaultProviderId = useCatalog((s) => s.settings.data?.defaultProviderId)
  const levels = useLevels()
  const mapped = levels.filter((l) => value?.[l.id]?.providerId || value?.[l.id]?.model).length

  const setRow = (tier: ModelTier, choice: ModelChoice): void => onChange(cleanTierModels({ ...(value ?? {}), [tier]: choice }))

  const applyRecommended = async (): Promise<void> => {
    const preset = recommendedTierModels(providers, defaultProviderId)
    if (preset.providers.length === 0) {
      toast.error('No provider for the recommended tiers', preset.message)
      return
    }
    const ok = await confirm({ title: 'Apply the recommended tier mapping?', message: describeTierPreset(preset, providers), confirmLabel: 'Apply' })
    if (ok) onChange(cleanTierModels({ ...(value ?? {}), ...preset.mapping }))
  }

  const clearAll = async (): Promise<void> => {
    const ok = await confirm({ title: 'Clear the tier mapping?', message: 'Steps go back to the provider’s model for their tier.', confirmLabel: 'Clear', danger: true })
    if (ok) onChange(undefined)
  }

  return (
    <div className="kind-models">
      <div className="kind-models__actions">
        <Button size="sm" icon="sparkles" onClick={() => void applyRecommended()}>Apply recommended…</Button>
        <span className="spacer" />
        <Button size="sm" variant="danger" disabled={mapped === 0} onClick={() => void clearAll()}>Clear all…</Button>
      </div>
      <ul className="kind-models__rows" aria-labelledby={labelledBy}>
        {levels.map((level) => (
          <li key={level.id} className="kind-models__row">
            <div className="kind-models__kind">
              <span className="kind-models__name">{level.label}</span>
              {level.description ? <span className="faint kind-models__tier">{level.description}</span> : null}
            </div>
            <ProviderModelPicker
              compact
              hideLabels
              labelPrefix={level.label}
              level={level.id}
              inheritLabel={inheritLabel}
              value={value?.[level.id] ?? {}}
              onChange={(choice) => setRow(level.id, choice)}
            />
          </li>
        ))}
      </ul>
    </div>
  )
}
