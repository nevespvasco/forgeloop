import type { RunSummary } from '@shared/domain'
import { api } from '@/api'
import { overlayLive } from '@/lib/board'
import { useAsync } from '@/lib/hooks'
import { isActiveStatus } from '@/lib/runReducer'
import { useLiveSummaries, useRuns } from '@/state/runs'

const RECENT = 10

/** The latest runs of a factory, and the one shown when the URL names none: the newest active run, else the newest run. */
export function useRecentRuns(factoryId: string): { runs: RunSummary[]; runId: string | undefined; loading: boolean; error: string | undefined; reload(): void } {
  const live = useLiveSummaries()
  const finished = useRuns((s) => s.finishedTick)
  const started = useRuns((s) => s.startedTick)
  const { data, loading, error, reload } = useAsync(() => api.runs.list({ factoryId, limit: RECENT }), [factoryId, finished, started])
  const mine = Object.fromEntries(Object.entries(live).filter(([, r]) => r.factoryId === factoryId))
  const runs = overlayLive(data ?? [], mine).sort((a, b) => b.startedAt - a.startedAt).slice(0, RECENT)
  // Only the first answer counts as loading: a refresh after a run finishes keeps showing what is there.
  return { runs, runId: runs.find((r) => isActiveStatus(r.status))?.id ?? runs[0]?.id, loading: loading && data === undefined, error, reload }
}
