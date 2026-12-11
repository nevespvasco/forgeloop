import { useId } from 'react'
import type { ProviderTierTable, ProviderView } from '@shared/domain'
import type { ModelTier } from '@shared/domain-helpers'
import { tierFit } from '@shared/model-strategy'
import { Button } from '@/components/Button'
import { Combobox } from '@/components/Combobox'
import { Toolbar } from '@/components/Toolbar'
import { confirm } from '@/state/confirm'
import { useLevels } from '@/lib/useLevels'
import { useModelOptions } from '@/lib/useModelOptions'
import { ModelRow } from './ModelRow'
import './models.css'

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
  const useSuggested = (): void => {
    const next: ProviderTierTable = {}
    for (const { id: tier } of levels) {
      const model = suggestion(tier)
      if (model) next[tier] = model
    }
    onChange(Object.keys(next).length ? next : undefined)
  }
  const anySuggestion = levels.some((l) => suggestion(l.id))
  return (
    <div className="model-rows-editor">
      <Toolbar label={`${provider.name} model actions`}>
        <Button
          size="sm"
          variant="danger"
          disabled={!value}
          onClick={async () => {
            const ok = await confirm({ title: 'Clear these models?', message: 'This provider goes back to its default model for each level.', confirmLabel: 'Clear', danger: true })
            if (ok) onChange(undefined)
          }}
        >
          Clear all…
        </Button>
        <Button size="sm" icon="sparkles" disabled={!anySuggestion} onClick={useSuggested}>Use suggested</Button>
      </Toolbar>
      <ul className="model-rows" aria-label={`${provider.name} models per tier`}>
        {levels.map((level) => {
          const tier = level.id
          const suggested = suggestion(tier)
          return (
            <ModelRow key={tier} name={level.label} htmlFor={`${baseId}-${tier}`} note={level.description}>
              <Combobox
                id={`${baseId}-${tier}`}
                value={value?.[tier] ?? ''}
                options={models.options}
                loading={models.loading}
                placeholder={suggested ? `Suggested: ${suggested}` : provider.defaultModel ? `Default: ${provider.defaultModel}` : 'Provider default'}
                onChange={(model) => setRow(tier, model)}
              />
            </ModelRow>
          )
        })}
      </ul>
    </div>
  )
}
