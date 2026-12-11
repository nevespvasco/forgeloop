import { useMemo, useState } from 'react'
import { api } from '@/api'
import { dockRows, dockSummary } from '@/lib/allowance'
import { useNow } from '@/lib/clock'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { useRuns } from '@/state/runs'
import { useUi } from '@/state/ui'
import { Badge, type Tone } from '@/components/Badge'
import { Card } from '@/components/Card'
import { Collapse } from '@/components/Collapse'
import { EmptyState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Meter } from '@/components/Meter'
import { SkeletonBlock } from '@/components/Skeleton'
import { Tooltip } from '@/components/Tooltip'
import { AllowanceList } from './AllowanceList'
import './shell.css'

/** How many providers the card shows itself; the rest are one click away in the list. */
const TOP = 3
/** The dock's reset times only need to be right to the half minute. */
const TICK_MS = 30_000

const CHIP_TONE: Record<'ok' | 'warn' | 'over', Tone> = { ok: 'success', warn: 'warning', over: 'error' }

/**
 * Always visible at the bottom of the sidebar (ADR-0069): one line that says how many providers are close to a limit, the
 * few closest with their reset time, and a way into the full list. The card's size does not grow with the number of
 * providers, so it stays the same with ten or a thousand.
 */
export function AllowanceDock() {
  const finished = useRuns((s) => s.finishedTick)
  const providers = useCatalog((s) => s.providers.data)
  const settings = useCatalog((s) => s.settings.data)
  const { data, error, loading } = useAsync(async () => ({ allowance: await api.spend.allowance(), today: await api.spend.today() }), [finished, providers, settings?.dailyBudgetUsd, settings?.dailyMaxTokens])
  const now = Math.floor(useNow() / TICK_MS) * TICK_MS
  const [listOpen, setListOpen] = useState(false)
  const minimized = useUi((s) => s.allowanceMinimized)
  const toggle = useUi((s) => s.toggleAllowance)

  const rows = useMemo(() => {
    if (!data) return []
    const tokens = new Map(data.today.providers.flatMap((p) => (p.providerId ? [[p.providerId, p.tokens] as const] : [])))
    return dockRows(data.allowance, tokens, now)
  }, [data, now])
  const summary = dockSummary(rows)

  if (data === undefined) {
    if (loading) {
      return (
        <Card className="dock" aria-label="Provider allowance">
          <SkeletonBlock rows={2} label="Loading provider allowance" />
        </Card>
      )
    }
    return error ? (
      <Card className="dock" aria-label="Provider allowance">
        <EmptyState inline title="Could not read the provider allowance." />
      </Card>
    ) : null
  }
  // No provider has a limit or any use today: there is nothing to say, so the dock stays out of the way.
  if (rows.length === 0) return null

  const attention = summary.over > 0 ? { level: 'over' as const, text: `${summary.over} used up` } : summary.close > 0 ? { level: 'warn' as const, text: `${summary.close} close` } : { level: 'ok' as const, text: 'All clear' }
  return (
    <>
      <Card className={`dock${minimized ? ' dock--minimized' : ''}`} aria-label="Provider allowance">
        <button type="button" className="dock__header" aria-expanded={!minimized} aria-controls="dock-body" aria-label={minimized ? 'Show provider allowance' : 'Minimize provider allowance'} onClick={toggle}>
          <span className="dock__title">Allowance</span>
          <span role="status">
            <Badge tone={CHIP_TONE[attention.level]}>{attention.text}</Badge>
          </span>
          <Icon name={minimized ? 'chevronUp' : 'chevronDown'} size={14} />
        </button>
        <Collapse open={!minimized} id="dock-body">
          <div className="dock__body">
            <ul className="dock__rows">
              {rows.slice(0, TOP).map((row) => (
                <li key={row.providerId}>
                  <Tooltip label={row.detail} side="right">
                    <button type="button" className={`dock__row dock__row--${row.level}`} onClick={() => navigate({ page: 'settings', section: 'providers' })}>
                      <span className="dock__name">{row.name}</span>
                      <span className="dock__text">{row.text}</span>
                      <Meter size="sm" label={`${row.name}: ${row.text}`} ratio={row.ratio} level={row.level} valueText={`${Math.round((row.ratio ?? 0) * 100)}% used`} />
                    </button>
                  </Tooltip>
                </li>
              ))}
            </ul>
            {rows.length > TOP ? (
              <button type="button" className="dock__all" onClick={() => setListOpen(true)}>
                View all {rows.length.toLocaleString()}
              </button>
            ) : null}
          </div>
        </Collapse>
      </Card>
      {rows.length > TOP ? <AllowanceList open={listOpen} onClose={() => setListOpen(false)} rows={rows} /> : null}
    </>
  )
}
