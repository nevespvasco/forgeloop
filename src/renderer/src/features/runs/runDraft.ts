import { hotStore } from '@/state/hot'

interface RunDraft {
  input: string
}

interface RunDraftState {
  drafts: Record<string, RunDraft | undefined>
  patch(factoryId: string, patch: Partial<RunDraft>): void
}

const EMPTY: RunDraft = { input: '' }

/** Keeps the task text per factory while the user moves between tabs. */
export const useRunDrafts = hotStore<RunDraftState>(import.meta.hot, 'runDrafts', (set) => ({
  drafts: {},
  patch: (factoryId, patch) =>
    set((s) => ({ drafts: { ...s.drafts, [factoryId]: { ...(s.drafts[factoryId] ?? EMPTY), ...patch } } }))
}))

export function useRunDraft(factoryId: string): RunDraft {
  return useRunDrafts((s) => s.drafts[factoryId]) ?? EMPTY
}
