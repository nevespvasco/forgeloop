import { isCommandProvider } from '@shared/domain-helpers'
import type { AppInfo, Factory, Project, ProviderView, Settings } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { registerLevelsSource } from '@/lib/levels'
import { hotStore } from './hot'

export type LoadState = 'idle' | 'loading' | 'ready' | 'error'

interface Slice<T> {
  data: T
  state: LoadState
  error?: string
}

interface CatalogState {
  factories: Slice<Factory[]>
  projects: Slice<Project[]>
  providers: Slice<ProviderView[]>
  settings: Slice<Settings | null>
  appInfo: AppInfo | null
  /** Why the app details could not be read; undefined while they load or once they did. */
  appInfoError?: string
  loadFactories(): Promise<void>
  loadProjects(): Promise<void>
  loadProviders(): Promise<void>
  loadSettings(): Promise<void>
  loadAppInfo(): Promise<void>
  upsertFactory(factory: Factory): void
  removeFactory(id: string): void
  upsertProject(project: Project): void
  removeProject(id: string): void
  upsertProvider(provider: ProviderView): void
  removeProvider(id: string): void
  setSettings(settings: Settings): void
}

export function sortFactories(factories: readonly Factory[]): Factory[] {
  return [...factories].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
}

export const sortProjects = (projects: readonly Project[]): Project[] => [...projects].sort((a, b) => a.name.localeCompare(b.name))

export const useCatalog = hotStore<CatalogState>(import.meta.hot, 'catalog', (set, get) => {
  async function load<K extends 'factories' | 'projects' | 'providers' | 'settings'>(
    key: K,
    fetcher: () => Promise<CatalogState[K]['data']>
  ): Promise<void> {
    const current = get()[key]
    set({ [key]: { ...current, state: current.state === 'ready' ? 'ready' : 'loading', error: undefined } } as Partial<CatalogState>)
    try {
      const data = await fetcher()
      set({ [key]: { data, state: 'ready' } } as Partial<CatalogState>)
    } catch (error) {
      set({ [key]: { ...get()[key], state: 'error', error: errorMessage(error) } } as Partial<CatalogState>)
    }
  }

  return {
    factories: { data: [], state: 'idle' },
    projects: { data: [], state: 'idle' },
    providers: { data: [], state: 'idle' },
    settings: { data: null, state: 'idle' },
    appInfo: null,
    loadFactories: () => load('factories', async () => sortFactories(await api.factories.list())),
    loadProjects: () => load('projects', async () => sortProjects(await api.projects.list())),
    loadProviders: () => load('providers', () => api.providers.list()),
    loadSettings: () => load('settings', () => api.settings.get()),
    loadAppInfo: async () => {
      try {
        set({ appInfoError: undefined })
        set({ appInfo: await api.app.info() })
      } catch (error) {
        set({ appInfo: null, appInfoError: errorMessage(error) })
      }
    },
    upsertFactory: (factory) =>
      set((s) => {
        const others = s.factories.data.filter((f) => f.id !== factory.id)
        return { factories: { ...s.factories, data: sortFactories([...others, factory]) } }
      }),
    removeFactory: (id) =>
      set((s) => ({ factories: { ...s.factories, data: s.factories.data.filter((f) => f.id !== id) } })),
    upsertProject: (project) =>
      set((s) => ({ projects: { ...s.projects, state: 'ready', data: sortProjects([...s.projects.data.filter((p) => p.id !== project.id), project]) } })),
    removeProject: (id) =>
      set((s) => ({ projects: { ...s.projects, data: s.projects.data.filter((p) => p.id !== id) } })),
    upsertProvider: (provider) =>
      set((s) => {
        const exists = s.providers.data.some((p) => p.id === provider.id)
        const data = exists
          ? s.providers.data.map((p) => (p.id === provider.id ? provider : p))
          : [...s.providers.data, provider]
        return { providers: { ...s.providers, data } }
      }),
    removeProvider: (id) =>
      set((s) => ({ providers: { ...s.providers, data: s.providers.data.filter((p) => p.id !== id) } })),
    setSettings: (settings) => set((s) => ({ settings: { ...s.settings, data: settings, state: 'ready' } }))
  }
})

// Plain functions (labels, summaries) read the levels through this, so they need no hook and no import of the store.
registerLevelsSource(() => useCatalog.getState().settings.data?.modelLevels)

/** A provider can run work when it is enabled and has what it needs (a key, or a command). */
export function isProviderUsable(provider: ProviderView): boolean {
  if (!provider.enabled) return false
  if (isCommandProvider(provider)) return !!provider.command?.trim()
  return !provider.requiresKey || provider.hasSecret
}

/** " (off)" / " (needs a key)" / " (no command)" for a listed provider that cannot run work yet; empty when it can. */
export function providerStatusSuffix(provider: ProviderView): string {
  if (isProviderUsable(provider)) return ''
  if (!provider.enabled) return ' (off)'
  return isCommandProvider(provider) ? ' (no command)' : ' (needs a key)'
}

export function providerLabel(providers: readonly ProviderView[], id: string | undefined): string {
  return providers.find((p) => p.id === id)?.name ?? id ?? 'Default'
}
