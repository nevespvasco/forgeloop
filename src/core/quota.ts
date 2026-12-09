import type { ProviderConfig } from '@shared/domain'
import { mergeAllowance, type ProviderAllowance, type QuotaWindow, type SpendReport } from '@shared/spend'
import { readJson, writeJson } from './store/fs-util'

/**
 * What each provider last said about its own limits (the Claude CLI's 5-hour and weekly windows), kept on this machine so the
 * meters survive a restart, and merged with the daily limits counted from run history (ADR-0069). Nothing here calls the
 * network: a snapshot only changes when a run talks to the provider.
 */
export interface QuotaServiceDeps {
  file: string
  providers(): Promise<ProviderConfig[]>
  today(): Promise<SpendReport>
  now?(): number
}

export interface QuotaService {
  /** Replaces what the provider last reported. Never throws: a failed save only means the snapshot is not kept across a restart. */
  observe(providerId: string, windows: readonly QuotaWindow[]): void
  /** One entry per provider the user has, with something to show: its reported windows and its daily limit. */
  allowance(): Promise<ProviderAllowance[]>
}

interface Snapshot {
  windows: QuotaWindow[]
  observedAt: number
}

const MAX_WINDOWS = 12

const isSnapshot = (value: unknown): value is Snapshot => {
  const v = value as Snapshot | null
  return !!v && typeof v.observedAt === 'number' && Array.isArray(v.windows)
}

export function createQuotaService(deps: QuotaServiceDeps): QuotaService {
  const now = deps.now ?? Date.now
  let snapshots: Map<string, Snapshot> | undefined
  let saving: Promise<void> = Promise.resolve()

  const load = async (): Promise<Map<string, Snapshot>> => {
    if (snapshots) return snapshots
    const stored = await readJson<Record<string, unknown>>(deps.file).catch(() => undefined)
    // A file edited by hand or left by another version: keep what has the shape, drop the rest.
    const loaded = new Map<string, Snapshot>()
    for (const [id, value] of Object.entries(stored ?? {})) if (isSnapshot(value)) loaded.set(id, { observedAt: value.observedAt, windows: value.windows.slice(0, MAX_WINDOWS) })
    return (snapshots ??= loaded)
  }

  return {
    observe(providerId, windows) {
      saving = saving
        .then(async () => {
          const all = await load()
          all.set(providerId, { windows: windows.slice(0, MAX_WINDOWS).map((w) => ({ ...w })), observedAt: now() })
          await writeJson(deps.file, Object.fromEntries(all))
        })
        .catch(() => undefined)
    },

    async allowance() {
      await saving
      const [all, providers, report] = await Promise.all([load(), deps.providers(), deps.today()])
      const at = now()
      return providers
        .filter((p) => p.enabled && p.added !== false)
        .map((p) => mergeAllowance(p, all.get(p.id), report.providers.find((line) => line.providerId === p.id), at))
        .filter((a) => a.windows.length > 0 || a.billing !== undefined)
    }
  }
}
