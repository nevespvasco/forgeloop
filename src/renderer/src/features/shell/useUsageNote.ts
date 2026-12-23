import { useEffect, useMemo, useState } from 'react'
import { api } from '@/api'
import { dockRows, dockSummary } from '@/lib/allowance'
import { useAsync } from '@/lib/hooks'
import { useCatalog } from '@/state/catalog'
import { useRuns } from '@/state/runs'

export interface UsageNote {
  level: 'ok' | 'warn' | 'over'
  text: string
  /** The whole sentence, for the name of the row. */
  label: string
}

/** The one figure about limits that is always in view, at the end of the Usage row (ADR-0069, ADR-0177): the rest is on that page. */
export function useUsageNote(): UsageNote | undefined {
  const finished = useRuns((s) => s.finishedTick)
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const { data } = useAsync(async () => ({ allowance: await api.spend.allowance(), today: await api.spend.today() }), [finished, providers, settings?.dailyBudgetUsd, settings?.dailyMaxTokens])
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return useMemo(() => {
    if (!data) return undefined
    const tokens = new Map(data.today.providers.flatMap((p) => (p.providerId ? [[p.providerId, p.tokens] as const] : [])))
    const rows = dockRows(data.allowance, tokens, now)
    const { over, close } = dockSummary(rows)
    if (over > 0) return { level: 'over', text: `${over} used up`, label: `${over} usage ${over === 1 ? 'limit is' : 'limits are'} used up` }
    if (close > 0) return { level: 'warn', text: `${close} close`, label: `${close} usage ${close === 1 ? 'limit is' : 'limits are'} close` }
    const ratio = rows.find((row) => row.ratio !== undefined)?.ratio
    if (ratio === undefined) return undefined
    const percent = `${Math.round(ratio * 100)}%`
    return { level: 'ok', text: percent, label: `${percent} of the tightest usage limit is used` }
  }, [data, now])
}
