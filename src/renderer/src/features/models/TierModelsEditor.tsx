import type { ModelChoice, TierModels } from '@shared/domain'
import { MODEL_TIERS, type ModelTier } from '@shared/domain-helpers'
import { cleanTierModels, recommendedTierModels } from '@shared/model-strategy'
import { Button } from '@/components/Button'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { describeTierPreset, tierOptionLabel } from '@/lib/modelStrategy'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import './models.css'

interface Props {
  value: TierModels | undefined
  onChange(next: TierModels | undefined): void
  /** What an unset row falls back to, e.g. "Kind mapping". */
  inheritLabel: string
  /** Heading id the rows are labelled by. */
  labelledBy: string
}

const TIER_HINT: Record<ModelTier, string> = {
  strong: 'Plans, specs, hard reviews; loops escalate here',
  balanced: 'Code that follows a plan, tests, fixes',
  fast: 'Docs, summaries, mechanical edits'
}

/** One provider + model row per difficulty tier (ADR-0037), with the recommended preset (applied only after confirmation). */
export function TierModelsEditor({ value, onChange, inheritLabel, labelledBy }: Props) {
  const providers = useCatalog((s) => s.providers.data)
  const defaultProviderId = useCatalog((s) => s.settings.data?.defaultProviderId)
  const mapped = MODEL_TIERS.filter((t) => value?.[t]?.providerId || value?.[t]?.model).length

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
    const ok = await confirm({ title: 'Clear the tier mapping?', message: 'Steps with a tier go back to the kind mapping.', confirmLabel: 'Clear', danger: true })
    if (ok) onChange(undefined)
  }

  return (
    <div className="kind-models">
      <div className="kind-models__actions">
        <Button size="sm" icon="sparkles" onClick={() => void applyRecommended()}>Apply recommended…</Button>
        <Button size="sm" variant="ghost" disabled={mapped === 0} onClick={() => void clearAll()}>Clear all</Button>
        <span className="faint" role="status">{mapped === 0 ? 'No tier is mapped yet.' : `${mapped} of ${MODEL_TIERS.length} tiers mapped.`}</span>
      </div>
      <ul className="kind-models__rows" aria-labelledby={labelledBy}>
        {MODEL_TIERS.map((tier) => (
          <li key={tier} className="kind-models__row">
            <div className="kind-models__kind">
              <span className="kind-models__name">{tierOptionLabel(tier)}</span>
              <span className="faint kind-models__tier">{TIER_HINT[tier]}</span>
            </div>
            <ProviderModelPicker
              compact
              hideLabels
              labelPrefix={tierOptionLabel(tier)}
              inheritLabel={inheritLabel}
              value={value?.[tier] ?? {}}
              onChange={(choice) => setRow(tier, choice)}
            />
          </li>
        ))}
      </ul>
    </div>
  )
}
