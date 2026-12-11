import { hotStore } from '@/state/hot'

const KEY = 'forgeloop.home.project'

/** A task waiting to be drafted into a factory, e.g. a follow-up the agent proposed (ADR-0084). The composer takes it once. */
export const useComposerSeed = hotStore<{ seed?: { task: string; projectId?: string }; set(seed: { task: string; projectId?: string } | undefined): void }>(import.meta.hot, 'composerSeed', (set) => ({
  seed: undefined,
  set: (seed) => set({ seed })
}))

/** The project the Home composer used last. Per viewer and best effort: blocked storage just means no memory. */
export function rememberedProject(): string | undefined {
  try {
    return window.localStorage.getItem(KEY) ?? undefined
  } catch {
    return undefined
  }
}

export function rememberProject(projectId: string): void {
  try {
    window.localStorage.setItem(KEY, projectId)
  } catch {
    // A private window or blocked storage: the choice just is not remembered.
  }
}
