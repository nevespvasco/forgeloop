import type { ProviderTestResult } from '@shared/domain'
import type { ProviderTestRecord } from '@/lib/providerStatus'
import { prefKey, readPref } from '@/lib/storageKeys'
import { hotStore } from './hot'

const KEY = 'provider-tests'

/** What the last "Test connection" said for each provider, kept across restarts. Only the verdict and the time are stored. */
function read(): Record<string, ProviderTestRecord> {
  try {
    const parsed: unknown = JSON.parse(readPref(window.localStorage, KEY) ?? '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, ProviderTestRecord> = {}
    for (const [id, value] of Object.entries(parsed)) {
      const v = value as Partial<ProviderTestRecord> | null
      if (v && typeof v.ok === 'boolean' && typeof v.at === 'number') out[id] = { ok: v.ok, at: v.at, ...(typeof v.command === 'string' ? { command: v.command } : {}) }
    }
    return out
  } catch {
    return {}
  }
}

function write(records: Record<string, ProviderTestRecord>): void {
  try {
    window.localStorage.setItem(prefKey(KEY), JSON.stringify(records))
  } catch {
    /* the remembered result is optional */
  }
}

interface ProviderTestsState {
  records: Record<string, ProviderTestRecord>
  /** Remember a finished test. `command` is the command it ran, so a later change of command no longer counts. */
  record(providerId: string, result: Pick<ProviderTestResult, 'ok'>, command?: string): void
  forget(providerId: string): void
}

export const useProviderTests = hotStore<ProviderTestsState>(import.meta.hot, 'providerTests', (set, get) => ({
  records: read(),
  record: (providerId, result, command) => {
    const records = { ...get().records, [providerId]: { ok: result.ok, at: Date.now(), ...(command ? { command } : {}) } }
    write(records)
    set({ records })
  },
  forget: (providerId) => {
    const { [providerId]: _gone, ...records } = get().records
    write(records)
    set({ records })
  }
}))
