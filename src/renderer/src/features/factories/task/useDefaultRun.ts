import { api } from '@/api'
import { useAsync } from '@/lib/hooks'
import { isActiveStatus } from '@/lib/runReducer'
import { useLiveSummaries, useRuns } from '@/state/runs'

/** The run shown when the URL names none: the newest active run, else the newest run. */
export function useDefaultRunId(factoryId: string): { runId: string | undefined; loading: boolean; error: string | undefined; reload(): void } {
  const live = useLiveSummaries()
  const finished = useRuns((s) => s.finishedTick)
  const { data, loading, error, reload } = useAsync(() => api.runs.list({ factoryId, limit: 1 }), [factoryId, finished])
  const mine = Object.values(live)
    .filter((r) => r.factoryId === factoryId)
    .sort((a, b) => b.startedAt - a.startedAt)
  // Only the first answer counts as loading: a refresh after a run finishes keeps showing what is there.
  return { runId: mine.find((r) => isActiveStatus(r.status))?.id ?? mine[0]?.id ?? data?.[0]?.id, loading: loading && data === undefined, error, reload }
}
