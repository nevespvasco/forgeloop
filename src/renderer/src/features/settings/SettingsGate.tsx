import type { ReactNode } from 'react'
import type { Settings } from '@shared/domain'
import { ErrorState } from '@/components/EmptyState'
import { SkeletonBlock } from '@/components/Skeleton'
import { useCatalog } from '@/state/catalog'

/** The root of every Settings section: one class, one vertical rhythm. `narrow` is for the sections that are forms. */
export function SettingsSection({ narrow, className, children }: { narrow?: boolean; className?: string; children: ReactNode }) {
  return <div className={`settings-section stack${narrow ? ' settings-section--narrow' : ''}${className ? ` ${className}` : ''}`}>{children}</div>
}

interface GateProps {
  /** Skeleton lines while the settings load. */
  rows?: number
  /** What the skeleton announces. */
  label?: string
  /** Wraps the section in the narrow form width. */
  narrow?: boolean
  children(settings: Settings): ReactNode
}

/**
 * The load gate of every section that reads the app settings: the skeleton while they load, the error with a retry when
 * they could not be read, and the section itself, in its root wrapper, once they are there.
 */
export function SettingsGate({ rows = 5, label = 'Loading settings', narrow, children }: GateProps) {
  const { data: settings, state, error } = useCatalog((s) => s.settings)
  const loadSettings = useCatalog((s) => s.loadSettings)
  if (state === 'error' && !settings) return <ErrorState title="Could not load settings" message={error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
  if (!settings) return <SkeletonBlock rows={rows} label={label} />
  return <SettingsSection narrow={narrow}>{children(settings)}</SettingsSection>
}
