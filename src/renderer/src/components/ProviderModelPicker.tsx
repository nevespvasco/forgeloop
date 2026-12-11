import { useId } from 'react'
import { isProviderAdded, type ModelTier } from '@shared/domain-helpers'
import { providerTierModel } from '@shared/model-strategy'
import { providerAvailability } from '@shared/provider-usage'
import type { ProviderView } from '@shared/domain'
import { useModelOptions } from '@/lib/useModelOptions'
import { useCatalog } from '@/state/catalog'
import { Select } from './Fields'
import { SuggestInput } from '@nevespvasco/dark-ui-kit'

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
  /** The level this picks a model for: with no model typed, the field shows the model that provider uses for it (Settings → Models). */
  level?: ModelTier
  /** Provider only. For when the model comes from somewhere else (a preset and the provider's tier table), so naming one here would compete with it. */
  hideModel?: boolean
}

/** Provider dropdown plus a model combobox seeded with the provider's suggested models. */
export function ProviderModelPicker({ value, onChange, inheritLabel, fallbackProviderId, level, compact, labelPrefix, hideLabels, hideModel }: Props) {
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const providerId = useId()
  const modelId = useId()

  const effective: ProviderView | undefined = providers.find(
    (p) => p.id === (value.providerId ?? fallbackProviderId ?? settings?.defaultProviderId)
  )
  const models = useModelOptions(effective)
  // With a level, the field says which model the provider really uses for it: its table row, a model that suits the level, or its default.
  const forLevel = level && effective ? providerTierModel(effective, level, settings?.providerTierModels)?.model : undefined
  // Without a provider the step's own (the factory's or the app's) decides, so there is no model to name yet.
  const modelPlaceholder = level && !value.providerId ? 'Chosen by the provider that runs the step' : forLevel ? `${effective?.name}: ${forLevel}` : effective?.defaultModel ? `Default: ${effective.defaultModel}` : 'Provider default'
  const selectable = providers.filter((p) => (p.enabled && isProviderAdded(p)) || p.id === value.providerId)
  const labelClass = hideLabels ? 'sr-only' : 'field__label'
  const label = (text: string): string => (labelPrefix ? `${labelPrefix} ${text.toLowerCase()}` : text)
  // A provider that was deleted or switched off stays named here, so the user sees it and picks another before running.
  const gone = value.providerId ? providerAvailability(value.providerId, providers) : 'available'
  const goneName = providers.find((p) => p.id === value.providerId)?.name ?? value.providerId
  const alertId = useId()

  return (
    <div className={`provider-picker${compact ? ' provider-picker--compact' : ''}`}>
      <div className="field">
        <label className={labelClass} htmlFor={providerId}>{label('Provider')}</label>
        <Select
          id={providerId}
          value={value.providerId ?? ''}
          aria-invalid={gone !== 'available' || undefined}
          aria-describedby={gone !== 'available' ? alertId : undefined}
          onChange={(e) => onChange({ providerId: e.target.value || undefined, model: undefined })}
        >
          <option value="">{inheritLabel}</option>
          {selectable.map((p) => (
            <option key={p.id} value={p.id}>{p.name}{p.enabled ? '' : isProviderAdded(p) ? ' (disabled)' : ' (deleted)'}</option>
          ))}
          {value.providerId && !providers.some((p) => p.id === value.providerId) ? (
            <option value={value.providerId}>{value.providerId} (deleted)</option>
          ) : null}
        </Select>
        {gone !== 'available' ? (
          <p id={alertId} className="field__error" role="alert">
            {goneName} {gone === 'removed' ? 'was deleted' : 'is switched off'}. Choose another provider to run or save this.
          </p>
        ) : null}
      </div>
      {hideModel ? null : (
      <div className="field">
        <label className={labelClass} htmlFor={modelId}>{label('Model')}</label>
        <SuggestInput mono
          id={modelId}
          value={value.model ?? ''}
          options={models.options}
          loading={models.loading}
          placeholder={modelPlaceholder}
          onValueChange={(model) => onChange({ ...value, model: model || undefined })}
        />
        {models.loading ? <p className="field__hint" role="status">Detecting models…</p> : null}
      </div>
      )}
    </div>
  )
}
