import { useId } from 'react'
import type { ProviderTierTable, ProviderView } from '@shared/domain'
import { MODEL_TIERS, type ModelTier } from '@shared/domain-helpers'
import { tierFit } from '@shared/model-strategy'
import { Button } from '@/components/Button'
import { Combobox } from '@/components/Combobox'
import { tierOptionLabel } from '@/lib/modelStrategy'
import { useModelOptions } from '@/lib/useModelOptions'
import './models.css'

interface Props {
  provider: ProviderView
  value: ProviderTierTable | undefined
  onChange(next: ProviderTierTable | undefined): void
}

const TIER_HINT: Record<ModelTier, string> = {
  strong: 'Plans, specs, hard reviews; loops escalate here',
  balanced: 'Code that follows a plan, tests, fixes',
  fast: 'Docs, summaries, mechanical edits'
}

/** The three tier rows of one provider: the model each difficulty uses (ADR-0051). An empty row uses the suggestion, or the provider's default. */
export function ProviderTierTableEditor({ provider, value, onChange }: Props) {
  const models = useModelOptions(provider)
  const baseId = useId()
  const setRow = (tier: ModelTier, model: string): void => {
    const next: ProviderTierTable = { ...(value ?? {}) }
    if (model.trim()) next[tier] = model.trim()
    else delete next[tier]
    onChange(Object.keys(next).length ? next : undefined)
  }
  const suggestion = (tier: ModelTier): string | undefined => {
    const fit = tierFit(provider, tier)
    return fit.score === 3 ? fit.model : undefined
  }
  const useSuggested = (): void => {
    const next: ProviderTierTable = {}
    for (const tier of MODEL_TIERS) {
      const model = suggestion(tier)
      if (model) next[tier] = model
    }
    onChange(Object.keys(next).length ? next : undefined)
  }
  const anySuggestion = MODEL_TIERS.some((tier) => suggestion(tier))
  return (
    <div className="kind-models">
      <ul className="kind-models__rows" aria-label={`${provider.name} models per tier`}>
        {MODEL_TIERS.map((tier) => {
          const suggested = suggestion(tier)
          return (
            <li key={tier} className="kind-models__row">
              <div className="kind-models__kind">
                <label className="kind-models__name" htmlFor={`${baseId}-${tier}`}>{tierOptionLabel(tier)}</label>
                <span className="faint kind-models__tier">{TIER_HINT[tier]}</span>
              </div>
              <Combobox
                id={`${baseId}-${tier}`}
                value={value?.[tier] ?? ''}
                options={models.options}
                loading={models.loading}
                placeholder={suggested ? `Suggested: ${suggested}` : provider.defaultModel ? `Default: ${provider.defaultModel}` : 'Provider default'}
                onChange={(model) => setRow(tier, model)}
              />
            </li>
          )
        })}
      </ul>
      <div className="kind-models__actions">
        <Button size="sm" icon="sparkles" disabled={!anySuggestion} onClick={useSuggested}>Use suggested</Button>
        <Button size="sm" variant="ghost" disabled={!value} onClick={() => onChange(undefined)}>Clear</Button>
      </div>
    </div>
  )
}
