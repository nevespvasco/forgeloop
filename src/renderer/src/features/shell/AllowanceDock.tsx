import { useEffect, useMemo, useState } from 'react'
import { api } from '@/api'
import { dockRows, dockSummary } from '@/lib/allowance'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { useRuns } from '@/state/runs'
import { useUi } from '@/state/ui'
import { Icon } from '@/components/Icon'
import { MeterBar } from './AllowanceMeterBar'
import { AllowanceList } from './AllowanceList'

/** How many providers the card shows itself; the rest are one click away in the list. */
const TOP = 3

/**
 * Always visible at the bottom of the sidebar (ADR-0069): one line that says how many providers are close to a limit, the
 * few closest with their reset time, and a way into the full list. The card's size does not grow with the number of
 * providers, so it stays the same with ten or a thousand.
 */
export function AllowanceDock() {
  const finished = useRuns((s) => s.finishedTick)
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const { data } = useAsync(async () => ({ allowance: await api.spend.allowance(), today: await api.spend.today() }), [finished, providers, settings?.dailyBudgetUsd, settings?.dailyMaxTokens])
  const [now, setNow] = useState(() => Date.now())
  const [listOpen, setListOpen] = useState(false)
  const minimized = useUi((s) => s.allowanceMinimized)
  const toggle = useUi((s) => s.toggleAllowance)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])

  const rows = useMemo(() => {
    if (!data) return []
    const tokens = new Map(data.today.providers.flatMap((p) => (p.providerId ? [[p.providerId, p.tokens] as const] : [])))
    return dockRows(data.allowance, tokens, now)
  }, [data, now])
  const summary = dockSummary(rows)
  if (rows.length === 0) return null

  // Closed, the line still says the one figure that matters: how many are used up or close, or the tightest limit.
  const tightest = rows.find((row) => row.ratio !== undefined)
  const attention = summary.over > 0 ? { level: 'over', text: `${summary.over} used up` } : summary.close > 0 ? { level: 'warn', text: `${summary.close} close` } : { level: 'ok', text: tightest?.ratio !== undefined ? `${Math.round(tightest.ratio * 100)}% used` : 'No limits' }
  return (
    <>
      <section className={`dock${minimized ? ' dock--minimized' : ''}`} aria-label="Usage limits">
        <button type="button" className="dock__header" aria-expanded={!minimized} aria-controls="dock-body" onClick={toggle}>
          <span className="dock__title">Usage limits</span>
          <span className={`dock__chip dock__chip--${attention.level}`} role="status">
            {attention.text}
          </span>
          <Icon name={minimized ? 'chevronUp' : 'chevronDown'} size={14} />
        </button>
        <div id="dock-body" className="dock__body" hidden={minimized}>
          <ul className="dock__rows">
            {rows.slice(0, TOP).map((row) => (
              <li key={row.providerId}>
                <button type="button" className={`dock__row dock__row--${row.level}`} title={row.detail} onClick={() => navigate({ page: 'settings', section: 'providers' })}>
                  <span className="dock__name">{row.name}</span>
                  <span className="dock__text">{row.text}</span>
                  {row.ratio !== undefined ? <MeterBar label={`${row.name}: ${row.text}`} ratio={row.ratio} level={row.level} /> : null}
                </button>
              </li>
            ))}
          </ul>
          {rows.length > TOP ? (
            <button type="button" className="dock__all" onClick={() => setListOpen(true)}>
              View all {rows.length.toLocaleString()}
            </button>
          ) : null}
        </div>
      </section>
      {rows.length > TOP ? <AllowanceList open={listOpen} onClose={() => setListOpen(false)} rows={rows} /> : null}
    </>
  )
}
