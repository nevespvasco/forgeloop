import { hotStore } from './hot'

export interface FactoryIdentity {
  name: string
  description: string
}

interface IdentityState {
  request: ({ defaults: FactoryIdentity; resolve: (result: FactoryIdentity | null) => void }) | null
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
 * The name and description of a factory are asked once, when it is created (ADR-0046). Promise-based, rendered by
 * `<NewFactoryHost />`; resolves null when dismissed.
 */
export function askFactoryIdentity(defaults: Partial<FactoryIdentity> = {}): Promise<FactoryIdentity | null> {
  return new Promise((resolve) => {
    useIdentityState.getState().request?.resolve(null)
    useIdentityState.setState({ request: { defaults: { name: defaults.name ?? '', description: defaults.description ?? '' }, resolve } })
  })
}
