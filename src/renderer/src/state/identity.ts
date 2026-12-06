import { hotStore } from './hot'

export interface FactoryIdentity {
  name: string
  description: string
}

export interface IdentityOptions {
  /** `rename` asks again for a factory that exists: "Rename factory", button "Save". */
  mode?: 'create' | 'rename'
  /** Names are unique within a project (ADR-0047): the project to check against. */
  projectId?: string | undefined
  /** The factory being renamed, so its own name is not a clash. */
  excludeId?: string | undefined
}

interface IdentityState {
  request: ({ defaults: FactoryIdentity; options: IdentityOptions; resolve: (result: FactoryIdentity | null) => void }) | null
  close(result: FactoryIdentity | null): void
}

export const useIdentityState = hotStore<IdentityState>(import.meta.hot, 'identity', (set, get) => ({
  request: null,
  close: (result) => {
    get().request?.resolve(result)
    set({ request: null })
  }
}))

/**
 * The name and description of a factory are asked when it is created and again when it is renamed (ADR-0047). Promise-based,
 * rendered by `<NewFactoryHost />`; resolves null when dismissed.
 */
export function askFactoryIdentity(defaults: Partial<FactoryIdentity> = {}, options: IdentityOptions = {}): Promise<FactoryIdentity | null> {
  return new Promise((resolve) => {
    useIdentityState.getState().request?.resolve(null)
    useIdentityState.setState({ request: { defaults: { name: defaults.name ?? '', description: defaults.description ?? '' }, options, resolve } })
  })
}
