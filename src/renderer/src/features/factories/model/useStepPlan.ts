import { useMemo } from 'react'
import type { Factory } from '@shared/domain'
import { withPresetModels } from '@shared/model-presets'
import { firstReadyProvider } from '@shared/model-strategy'
import { stepModelPlan, type StepModelRow } from '@/lib/modelStrategy'
import { useLevels } from '@/lib/useLevels'
import { useCatalog } from '@/state/catalog'

/** What every model step of a factory will use and why, with the models of the preset it follows. */
export function useStepPlan(factory: Factory | null): StepModelRow[] {
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const levels = useLevels()
  return useMemo(() => {
    if (!factory) return []
    const effective = withPresetModels(factory, settings?.savedPresets, settings?.builtInPresetModels)
    return stepModelPlan({
      factory: effective,
      providerTierModels: settings?.providerTierModels,
      autoProviderId: firstReadyProvider(providers)?.id,
      defaultProviderId: settings?.defaultProviderId,
      providers,
      levels
    })
  }, [factory, settings, providers, levels])
}
