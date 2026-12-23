import type { ReactNode } from 'react'
import type { Settings } from '@shared/domain'
import { ErrorState } from '@/components/EmptyState'
import { SkeletonBlock } from '@/components/Skeleton'
import { useCatalog } from '@/state/catalog'

/** Renders its children once the settings are here, and the loading or error state until then. */
export function SettingsGate({ children }: { children(settings: Settings): ReactNode }) {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)
  if (settings) return <>{children(settings)}</>
  if (state === 'error') return <ErrorState title="Could not load settings" message={error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
  return <div className="page__body"><SkeletonBlock rows={5} label="Loading settings" /></div>
}
