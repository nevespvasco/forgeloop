import { useEffect } from 'react'
import type { IntegrationKind, IntegrationStatus } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { hotStore } from './hot'

interface IntegrationsState {
  statuses: IntegrationStatus[]
  state: 'idle' | 'loading' | 'ready' | 'error'
  error?: string
  load(): Promise<void>
  /** Swap in the status a call returned (after saving or removing a token, or a connection test). */
  replace(status: IntegrationStatus): void
}

export const useIntegrations = hotStore<IntegrationsState>(import.meta.hot, 'integrations', (set, get) => ({
  statuses: [],
  state: 'idle',
  load: async () => {
    set({ state: get().state === 'ready' ? 'ready' : 'loading', error: undefined })
    try {
      set({ statuses: await api.integrations.status(), state: 'ready' })
    } catch (error) {
      set({ state: 'error', error: errorMessage(error) })
    }
  },
  replace: (status) =>
    set((s) => ({
      statuses: s.statuses.some((x) => x.kind === status.kind) ? s.statuses.map((x) => (x.kind === status.kind ? status : x)) : [...s.statuses, status]
    }))
}))

/** Usable now: switched on and holding a credential. */
export const isIntegrationUsable = (status: IntegrationStatus | undefined): boolean => !!status && status.enabled && status.configured

export const INTEGRATION_LABEL: Record<IntegrationKind, string> = { github: 'GitHub', notion: 'Notion', typesafe: 'TypeSafe', linear: 'Linear', slack: 'Slack', obsidian: 'Obsidian' }

/** TypeSafe's status (loading it once if nobody has), for the places that offer or explain judged conditions. */
export function useTypesafeStatus(): { status: IntegrationStatus | undefined; usable: boolean } {
  const statuses = useIntegrations((s) => s.statuses)
  const state = useIntegrations((s) => s.state)
  const load = useIntegrations((s) => s.load)
  useEffect(() => {
    if (state === 'idle') void load()
  }, [state, load])
  const status = statuses.find((s) => s.kind === 'typesafe')
  return { status, usable: isIntegrationUsable(status) }
}
