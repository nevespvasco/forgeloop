import { CardHeader } from '@nevespvasco/dark-ui-kit'
import { Card } from '@/components/Card'
import { Icon } from '@/components/Icon'
import { ProviderModelPicker } from '@/components/ProviderModelPicker'
import { SaveAsDefault } from '../SaveAsDefault'
import type { FactoryDraft } from '../useFactoryDraft'
import { ModelStrategyCard } from './ModelStrategyCard'

/** Model strategy: the factory's default provider and model, then how models are chosen per step. */
export function ModelSectionBody({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  if (!factory) return null
  return (
    <>
      <Card as="section" className="design__meta" aria-label="Default model">
        <CardHeader
          icon={<Icon name="sparkles" size={18} />}
          title={factory.modelStrategy === 'single' ? 'Default provider and model' : 'Default provider'}
          description="Used by every step that does not name its own."
          action={<SaveAsDefault factory={factory} section="model" />}
        />
        <ProviderModelPicker
          inheritLabel="App default"
          // One model for every step names it here; a preset leaves the model to the provider's tier table (Settings → Models).
          hideModel={factory.modelStrategy !== 'single'}
          value={{ providerId: factory.providerId, model: factory.model }}
          onChange={(choice) => update((f) => ({ ...f, providerId: choice.providerId, model: choice.model }))}
        />
      </Card>
      <ModelStrategyCard factory={factory} update={update} />
    </>
  )
}
