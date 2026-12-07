import { useId } from 'react'
import { isProviderAdded } from '@shared/domain-helpers'
import type { ProviderView } from '@shared/domain'
import { useModelOptions } from '@/lib/useModelOptions'
import { useCatalog } from '@/state/catalog'
import { Combobox } from './Combobox'
import { Select } from './Fields'

export interface ProviderChoice {
  providerId?: string
  model?: string
}

interface Props {
  value: ProviderChoice
  onChange(next: ProviderChoice): void
  /** Label for the "no explicit provider" option, e.g. "Factory default". */
  inheritLabel: string
  /** Provider whose models are suggested while no provider is chosen. */
  fallbackProviderId?: string
  compact?: boolean
  /** Prefix for the field labels ("Plan provider"); with `hideLabels` they are read by screen readers only. */
  labelPrefix?: string
  hideLabels?: boolean
  /** Provider only. For when the model comes from somewhere else (a preset and the provider's tier table), so naming one here would compete with it. */
  hideModel?: boolean
}

/** Provider dropdown plus a model combobox seeded with the provider's suggested models. */
export function ProviderModelPicker({ value, onChange, inheritLabel, fallbackProviderId, compact, labelPrefix, hideLabels, hideModel }: Props) {
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const providerId = useId()
  const modelId = useId()

  const effective: ProviderView | undefined = providers.find(
    (p) => p.id === (value.providerId ?? fallbackProviderId ?? settings?.defaultProviderId)
  )
  const models = useModelOptions(effective)
  const selectable = providers.filter((p) => (p.enabled && isProviderAdded(p)) || p.id === value.providerId)
  const labelClass = hideLabels ? 'sr-only' : 'field__label'
  const label = (text: string): string => (labelPrefix ? `${labelPrefix} ${text.toLowerCase()}` : text)

  return (
    <div className={`provider-picker${compact ? ' provider-picker--compact' : ''}`}>
      <div className="field">
        <label className={labelClass} htmlFor={providerId}>{label('Provider')}</label>
        <Select
          id={providerId}
          value={value.providerId ?? ''}
          onChange={(e) => onChange({ providerId: e.target.value || undefined, model: undefined })}
        >
          <option value="">{inheritLabel}</option>
          {selectable.map((p) => (
            <option key={p.id} value={p.id}>{p.name}{p.enabled ? '' : ' (disabled)'}</option>
          ))}
          {value.providerId && !providers.some((p) => p.id === value.providerId) ? (
            <option value={value.providerId}>{value.providerId} (missing)</option>
          ) : null}
        </Select>
      </div>
      {hideModel ? null : (
      <div className="field">
        <label className={labelClass} htmlFor={modelId}>{label('Model')}</label>
        <Combobox
          id={modelId}
          value={value.model ?? ''}
          options={models.options}
          loading={models.loading}
          placeholder={effective?.defaultModel ? `Default: ${effective.defaultModel}` : 'Provider default'}
          onChange={(model) => onChange({ ...value, model: model || undefined })}
        />
        {models.loading ? <p className="field__hint" role="status">Detecting models…</p> : null}
      </div>
      )}
    </div>
  )
}
