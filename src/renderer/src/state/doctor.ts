import type { DoctorCheck } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { hotStore } from './hot'

interface DoctorState {
  checks: DoctorCheck[]
  /** `idle` until the first run; `loading` keeps the previous checks visible while re-checking. */
  state: 'idle' | 'loading' | 'ready' | 'error'
  error?: string
  load(): Promise<void>
}

export const useDoctor = hotStore<DoctorState>(import.meta.hot, 'doctor', (set, get) => ({
  checks: [],
  state: 'idle',
  load: async () => {
    set({ state: 'loading', error: undefined })
    try {
      set({ checks: await api.app.doctor(), state: 'ready' })
    } catch (error) {
      set({ state: 'error', error: errorMessage(error), checks: get().checks })
    }
  }
}))

/** "Nothing is usable": a failed check about providers. Drives the first-run banner. */
export function hasProviderFailure(checks: readonly DoctorCheck[]): boolean {
  return checks.some((c) => c.status === 'fail' && /provider/i.test(`${c.id} ${c.label}`))
}

export function summarizeChecks(checks: readonly DoctorCheck[]): { fail: number; warn: number; ok: number } {
  return {
    fail: checks.filter((c) => c.status === 'fail').length,
    warn: checks.filter((c) => c.status === 'warn').length,
    ok: checks.filter((c) => c.status === 'ok').length
  }
}

export { setupProgress } from '@/lib/setupProgress'
