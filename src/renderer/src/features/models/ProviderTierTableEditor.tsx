import { useId } from 'react'
import type { ProviderTierTable, ProviderView } from '@shared/domain'
import type { ModelTier } from '@shared/domain-helpers'
import { tierFit } from '@shared/model-strategy'
import { Button } from '@/components/Button'
import { confirm } from '@/state/confirm'
import { useLevels } from '@/lib/useLevels'
import { useModelOptions } from '@/lib/useModelOptions'
import './models.css'
import { SuggestInput } from 'aifactory-ui'

interface Props {
  provider: ProviderView
  value: ProviderTierTable | undefined
  onChange(next: ProviderTierTable | undefined): void
}

/** One row per level for a provider: the model it uses for each (ADR-0051, ADR-0060). An empty row uses the suggestion for the three built-in levels, or the provider's default. */
export function ProviderTierTableEditor({ provider, value, onChange }: Props) {
  const models = useModelOptions(provider)
  const levels = useLevels()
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
  const useSuggested = async (): Promise<void> => {
    if (value && !(await confirm({ title: 'Use the suggested models?', message: `The models you chose for ${provider.name} are replaced.`, confirmLabel: 'Use suggested', danger: true }))) return
    const next: ProviderTierTable = {}
    for (const { id: tier } of levels) {
      const model = suggestion(tier)
      if (model) next[tier] = model
    }
    onChange(Object.keys(next).length ? next : undefined)
  }
  const anySuggestion = levels.some((l) => suggestion(l.id))
  return (
    <div className="kind-models">
      <ul className="kind-models__rows" aria-label={`${provider.name} models per level`}>
        {levels.map((level) => {
          const tier = level.id
          const suggested = suggestion(tier)
          return (
            <li key={tier} className="kind-models__row">
              <div className="kind-models__kind">
                <label className="kind-models__name" htmlFor={`${baseId}-${tier}`}>{level.label}</label>
                {level.description ? <span className="faint kind-models__tier">{level.description}</span> : null}
              </div>
              <SuggestInput
                id={`${baseId}-${tier}`}
                value={value?.[tier] ?? ''}
                mono options={models.options}
                loading={models.loading}
                placeholder={suggested ? `Suggested: ${suggested}` : provider.defaultModel ? `Default: ${provider.defaultModel}` : 'Provider default'}
                onValueChange={(model) => setRow(tier, model)}
              />
            </li>
          )
        })}
      </ul>
      <div className="kind-models__actions">
        <Button size="sm" icon="sparkles" disabled={!anySuggestion} onClick={() => void useSuggested()}>Use suggested</Button>
        <span className="spacer" />
        <Button
          size="sm"
          variant="danger"
          disabled={!value}
          onClick={async () => {
            const ok = await confirm({ title: 'Clear these models?', message: 'This provider goes back to its default model for each level.', confirmLabel: 'Clear', danger: true })
            if (ok) onChange(undefined)
          }}
        >
          Clear…
        </Button>
      </div>
    </div>
  )
}
