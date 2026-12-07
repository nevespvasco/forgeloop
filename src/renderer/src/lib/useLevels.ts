import { useMemo } from 'react'
import { modelLevels, type ModelLevel } from '@shared/domain-helpers'
import { useCatalog } from '@/state/catalog'

/** Every level, re-read when Settings change: the three built-in ones (as renamed) and the ones the user made. */
export function useLevels(): ModelLevel[] {
  const saved = useCatalog((s) => s.settings.data?.modelLevels)
  return useMemo(() => modelLevels(saved), [saved])
}
